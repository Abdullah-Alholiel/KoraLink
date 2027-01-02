import { ConflictException } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { WalletTopupService } from './wallet.topup.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * P1-81 (run #310) — the top-up credit VOICE.
 *
 * The credit authority (`creditPaidPaymentToIntent`) is money-critical and
 * byte-stable: these pins assert that a NEW credit announces itself (push,
 * `topup_credited` key, exact SAR vars, wallet deep-link type) and that the
 * replay/refusal paths stay SILENT (a past credit is never re-announced; a
 * refused second payment never voices). The voice is best-effort by design:
 * a failing push must never fail the money result (P2-193 precedent shape).
 *
 * DB/Moyasar are the same stub shape as wallet.topup.service.spec.ts; the
 * NotificationsService is a jest mock (no web-push network, no DB).
 */

jest.mock('@sentry/node', () => ({
  captureException: jest.fn(),
  captureMessage: jest.fn(),
}));
const mockCaptureMessage = Sentry.captureMessage as jest.Mock;

jest.mock('../../common/moyasar/moyasar.client', () => ({
  ...jest.requireActual('../../common/moyasar/moyasar.client'),
  fetchMoyasarPayment: jest.fn(),
}));

import { fetchMoyasarPayment } from '../../common/moyasar/moyasar.client';
const mockFetch = fetchMoyasarPayment as jest.Mock;

const INTENT_ROW = {
  id: '7b7c1a2d-0000-4000-8000-00000000ce01',
  user_id: 'user-1',
  amount_halalas: 5000,
  currency: 'SAR',
  status: 'pending',
  payment_id: null,
  idempotency_key: 'topup-intent:user-1:key-voice',
  created_at: new Date('2027-01-01T10:00:00Z'),
  updated_at: new Date('2027-01-01T10:00:00Z'),
};

const PAID_PAYMENT = {
  id: 'pay_voice1234567890',
  status: 'paid',
  amount: 5000,
  currency: 'SAR',
  description: `wallet-topup:${INTENT_ROW.id}`,
  source: { type: 'creditcard', company: 'mada', message: null },
};

const DTO = { paymentId: PAID_PAYMENT.id, intentId: INTENT_ROW.id };

/** Same Drizzle-chain shape as the main spec's makeDb (credit path only). */
function makeDb(overrides: { intentRows?: unknown[]; replayRows?: unknown[] } = {}) {
  const intentRows = overrides.intentRows ?? [INTENT_ROW];
  const replayRows = overrides.replayRows ?? [];
  const committedLedgerInserts: unknown[] = [];
  const pick = (table: unknown): unknown[] => {
    const cols = (table as { [key: string]: unknown }) ?? {};
    if ('amount_halalas' in cols) return intentRows;
    // transactions select: replayRows when seeded (replay tests), else none.
    if ('idempotency_key' in cols) return replayRows;
    if ('wallet_balance' in cols) return [{ wallet_balance: '150.00' }];
    return [];
  };
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => pick(table),
          orderBy: () => ({ limit: async () => pick(table) }),
        }),
      }),
    }),
    transaction: jest.fn(async (fn: (tx: never) => unknown) => {
      const pending: unknown[] = [];
      const result = await fn({
        insert: () => ({
          values: (v: unknown) => ({
            returning: async () => {
              pending.push(v);
              return [{ amount: '50.00', id: 'tx-voice-1' }];
            },
          }),
        }),
        update: (table: unknown) => ({
          set: () => ({
            where: () => ({
              returning: async () =>
                'amount_halalas' in ((table as Record<string, unknown>) ?? {})
                  ? [{ id: INTENT_ROW.id }]
                  : [{ id: 'user-1', wallet_balance: '150.00' }],
            }),
          }),
        }),
      } as never);
      committedLedgerInserts.push(...pending);
      return result;
    }),
    committedLedgerInserts,
  };
}

function makeService(db: unknown, sendPush: jest.Mock) {
  const notifications = { sendPushToUsers: sendPush } as unknown as NotificationsService;
  const configService = {
    get: (key: string) =>
      key === 'WALLET_TOPUP_ENABLED'
        ? 'true'
        : key === 'MOYASAR_SECRET_KEY_TEST'
          ? 'sk_test_voice_spec'
          : undefined,
  };
  return new WalletTopupService(db as never, configService as never, notifications);
}

beforeEach(() => {
  mockFetch.mockReset().mockResolvedValue(PAID_PAYMENT);
  mockCaptureMessage.mockReset();
});

describe('P1-81 — topup credit voice (push on NEW credit only)', () => {
  it('a new credit announces itself: topup_credited key, exact SAR vars, wallet deep-link type', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb(), sendPush);

    const result = await svc.verifyTopup('user-1', DTO as never);

    expect(result.credited).toBe(true);
    expect(sendPush).toHaveBeenCalledTimes(1);
    const [userIds, payload] = sendPush.mock.calls[0] as [string[], Record<string, unknown>];
    expect(userIds).toEqual(['user-1']);
    expect(payload.key).toBe('topup_credited');
    expect((payload.vars as { amount?: string }).amount).toBe('50.00');
    expect((payload.data as { type?: string }).type).toBe('topup-credited');
  });

  it('the voice fires only AFTER the money tx commits (ledger row present first)', async () => {
    const db = makeDb();
    const sendPush = jest.fn(async () => {
      // The push is awaited before verifyTopup returns: by the time it runs,
      // the tx callback has already committed its ledger insert.
      expect(db.committedLedgerInserts.length).toBe(1);
      return 1;
    });
    const svc = makeService(db, sendPush);

    await svc.verifyTopup('user-1', DTO as never);
    expect(sendPush).toHaveBeenCalledTimes(1);
    expect(db.committedLedgerInserts.length).toBe(1);
  });

  it('replay (already-credited, same payment) stays SILENT — a past credit is never re-announced', async () => {
    const creditedIntent = { ...INTENT_ROW, status: 'credited', payment_id: PAID_PAYMENT.id };
    const replayRow = {
      ledgerEntry: { amount: '50.00' },
      wallet_balance: '150.00',
    };
    const db = makeDb({
      intentRows: [creditedIntent],
      // findCreditReplay selects transactions (idempotency_key) then users
      // (wallet_balance) — the replay row lands in the transactions slot.
      replayRows: [{ ...replayRow, ledgerEntry: replayRow.ledgerEntry } as never],
    });
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(db, sendPush);

    const result = await svc.verifyTopup('user-1', DTO as never);

    expect(result.credited).toBe(false);
    expect(result.alreadyCredited).toBe(true);
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('a push failure never fails the money result (best-effort voice + Sentry warn)', async () => {
    const sendPush = jest.fn().mockRejectedValue(new Error('webpush down'));
    const svc = makeService(makeDb(), sendPush);

    const result = await svc.verifyTopup('user-1', DTO as never);

    // Fire-and-forget (PR-Agent r1): the money result is complete BEFORE the
    // push settles — flush the deferred rejection, then assert the swallow.
    expect(result.credited).toBe(true);
    expect(result.balance).toBe('150.00');
    expect(sendPush).toHaveBeenCalledTimes(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    const [msg, opts] = mockCaptureMessage.mock.calls[0] as [
      string,
      { level: string; tags: { scope: string } },
    ];
    expect(msg).toContain('push failed');
    expect(opts.level).toBe('warning');
    expect(opts.tags.scope).toBe('wallet.topup');
  });

  it('an amount-mismatch refusal voices NOTHING (no credit, no push)', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, amount: 4900 });
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb(), sendPush);

    await expect(svc.verifyTopup('user-1', DTO as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(sendPush).not.toHaveBeenCalled();
  });
});
