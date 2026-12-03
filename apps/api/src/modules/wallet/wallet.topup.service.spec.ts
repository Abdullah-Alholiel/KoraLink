import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import * as Sentry from '@sentry/node';
import {
  WalletTopupService,
  sarToHalalas,
  WEBHOOK_INTENT_DESC_PREFIX,
} from './wallet.topup.service';
import { MoyasarHttpError } from '../../common/moyasar/moyasar.client';

jest.mock('@sentry/node', () => ({
  captureException: jest.fn(),
  captureMessage: jest.fn(),
}));
const mockCaptureMessage = Sentry.captureMessage as jest.Mock;

/**
 * P0-2 (run #169) — Moyasar wallet top-up service specs.
 *
 * Security-critical paths: flag gating, amount bounds, intent ownership,
 * paid/currency/amount assertions before ANY credit, single-tx credit+flip,
 * and idempotent replay (sequential + race). DB is a stubbed Drizzle chain;
 * the Moyasar client is jest-mocked so nothing here touches the network.
 */

jest.mock('../../common/moyasar/moyasar.client', () => ({
  ...jest.requireActual('../../common/moyasar/moyasar.client'),
  fetchMoyasarPayment: jest.fn(),
}));

import { fetchMoyasarPayment } from '../../common/moyasar/moyasar.client';
const mockFetch = fetchMoyasarPayment as jest.Mock;

const INTENT_ROW = {
  id: 'intent-1',
  user_id: 'user-1',
  amount_halalas: 5000,
  currency: 'SAR',
  status: 'pending',
  payment_id: null,
  idempotency_key: 'topup-intent:user-1:key-1',
  created_at: new Date('2026-10-27T10:00:00Z'),
  updated_at: new Date('2026-10-27T10:00:00Z'),
};

const PAID_PAYMENT = {
  id: 'pay_test1234567890',
  status: 'paid',
  amount: 5000,
  currency: 'SAR',
  description: 'wallet-topup:intent-1',
  source: { type: 'creditcard', company: 'mada', message: null },
};

/** Minimal Drizzle-shaped db stub; select().from(table) resolves by table key. */
function makeDb(overrides: {
  intentRows?: unknown[];
  /** Queue of per-select result sets for the intents table (first = pre-insert, later = replays). */
  intentSelectQueue?: unknown[][];
  /** t_eadbc741 (D4): rows for the newest-resumable-intent select (empty = no resumable intent). */
  resumableRows?: unknown[];
  txRows?: unknown[];
  balanceRows?: unknown[];
  insertIntentReturning?: unknown[];
  txInsertReturning?: unknown[];
  txUpdateUserReturning?: unknown[];
  /** P2-282: rows returned by the in-tx intent flip (empty = lost the race). */
  txUpdateIntentReturning?: unknown[];
  insertThrowsUnique?: boolean;
  /** t_eadbc741 (D4): result of the resume-claim UPDATE (§1.5 rowCount/count shapes). */
  claimResult?: { rowCount?: number; count?: number };
} = {}) {
  const o = {
    intentRows: [INTENT_ROW],
    intentSelectQueue: undefined as unknown[][] | undefined,
    resumableRows: [] as unknown[],
    txRows: [],
    balanceRows: [{ wallet_balance: '150.00' }],
    insertIntentReturning: [{ ...INTENT_ROW }],
    txInsertReturning: [{ amount: '50.00', id: 'tx-1' }],
    txUpdateUserReturning: [{ id: 'user-1', wallet_balance: '150.00' }],
    txUpdateIntentReturning: [{ id: 'intent-1' }],
    insertThrowsUnique: false,
    claimResult: { rowCount: 1 },
    ...overrides,
  };

  const pick = (table: unknown): unknown[] => {
    const cols = (table as { [key: string]: unknown }) ?? {};
    // transactions carries idempotency_key; wallet_topup_intents carries
    // amount_halalas; users carries wallet_balance — cheap discriminator.
    if ('amount_halalas' in cols) {
      if (o.intentSelectQueue && o.intentSelectQueue.length > 0) {
        return o.intentSelectQueue.shift() ?? [];
      }
      // t_eadbc741 (D4): in createTopupIntent the FIRST intents select is the
      // idempotency-key replay check; the SECOND is the resumable-intent
      // lookup. Later selects (verify/webhook ownership checks are single)
      // also serve the resumable set so the stub stays forgiving.
      intentsSelectCount += 1;
      if (intentsSelectCount >= 2) return o.resumableRows;
      return o.intentRows;
    }
    if ('idempotency_key' in cols) return o.txRows;
    if ('wallet_balance' in cols) return o.balanceRows;
    return [];
  };

  let intentsSelectCount = 0;

  /** Direct (non-tx) update().set() payloads — flipIntentFailed assertion surface. */
  const capturedUpdates: unknown[] = [];
  const capturedUpdateWhereArgs: unknown[] = [];
  /** where() args of every non-tx select, in call order — D4 predicate render checks. */
  const capturedWhereArgs: unknown[] = [];
  let insertCalls = 0;

  const selectChain = () => ({
    from: (_table: unknown) => ({
      where: (w: unknown) => {
        capturedWhereArgs.push(w);
        return {
          limit: async () => pick(_table),
          // t_eadbc741 (D4): the resumable-intent select chains orderBy().limit()
          // (same shape as the race re-select); the queue order covers it.
          orderBy: () => ({
            limit: async () => pick(_table),
          }),
        };
      },
    }),
  });

  return {
    select: () => selectChain(),
    insert: () => ({
      values: () => ({
        returning: async () => {
          insertCalls += 1;
          if (o.insertThrowsUnique) {
            const err = new Error('unique violation') as Error & { code: string; constraint: string };
            err.code = '23505';
            err.constraint = 'wallet_topup_intents_idempotency_key_unique';
            throw err;
          }
          return o.insertIntentReturning;
        },
      }),
    }),
    update: () => ({
      set: (v: unknown) => {
        capturedUpdates.push(v);
        return {
          where: (w: unknown) => {
            capturedUpdateWhereArgs.push(w);
            // The resume-claim UPDATE's result is awaited and read via the
            // §1.5 guard (rowCount ?? count) — hand back the configured shape.
            return o.claimResult;
          },
        };
      },
    }),
    /** Direct update().set() payloads (flipIntentFailed assertion surface). */
    capturedUpdates,
    /** where() args of direct update() calls, in order (flip guard render checks). */
    capturedUpdateWhereArgs,
    /** Raw where() args per select call, in order (D4 predicate assertions). */
    selectWhereArgs: capturedWhereArgs,
    /** Number of non-tx insert attempts (D4 no-new-row assertions). */
    get insertCalls() {
      return insertCalls;
    },
    /** Ledger rows inserted by tx callbacks that COMMITTED (rolled-back ones are dropped). */
    committedLedgerInserts: [] as unknown[],
    transaction: jest.fn(async function (this: { committedLedgerInserts: unknown[] }, fn: (tx: never) => unknown) {
      const pending: unknown[] = [];
      const result = await fn({
        insert: () => ({
          values: (v: unknown) => ({
            returning: async () => {
              pending.push(v);
              return o.txInsertReturning;
            },
          }),
        }),
        update: (table: unknown) => ({
          set: () => ({
            where: () => ({
              returning: async () =>
                'amount_halalas' in ((table as Record<string, unknown>) ?? {})
                  ? o.txUpdateIntentReturning
                  : o.txUpdateUserReturning,
            }) as never,
          }),
        }),
      } as never);
      this.committedLedgerInserts.push(...pending);
      return result;
    }),
  };
}

function makeService(db: unknown, env: Record<string, string | undefined>) {
  const configService = {
    get: jest.fn().mockImplementation((key: string) => env[key]),
  } as any;
  return new WalletTopupService(db as never, configService);
}

const ENV_OFF = { WALLET_TOPUP_ENABLED: undefined };
const ENV_ON = {
  WALLET_TOPUP_ENABLED: 'true',
  MOYASAR_SECRET_KEY_TEST: 'sk_test_dummy_for_specs',
  MOYASAR_PUBLISHABLE_KEY_TEST: 'pk_test_dummy_for_specs',
};

beforeEach(() => {
  mockFetch.mockReset();
  mockCaptureMessage.mockReset();
});

describe('sarToHalalas', () => {
  it('converts SAR to halalas exactly', () => {
    expect(sarToHalalas(50)).toBe(5000);
    expect(sarToHalalas(10.5)).toBe(1050);
    expect(sarToHalalas(0.99)).toBe(99);
  });
  it('rejects non-positive results', () => {
    expect(() => sarToHalalas(0)).toThrow(BadRequestException);
    expect(() => sarToHalalas(-5)).toThrow(BadRequestException);
  });
});

describe('getTopupConfig', () => {
  it('withholds the key and reports disabled when the flag is off', () => {
    const svc = makeService(makeDb(), { ...ENV_OFF, MOYASAR_PUBLISHABLE_KEY_TEST: 'pk_x' });
    expect(svc.getTopupConfig()).toEqual({
      enabled: false,
      publishableKey: null,
      minAmount: 5,
      maxAmount: 2000,
    });
  });
  it('reports enabled with the key when flag + key are present', () => {
    const svc = makeService(makeDb(), ENV_ON);
    const cfg = svc.getTopupConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.publishableKey).toBe('pk_test_dummy_for_specs');
    expect(cfg.minAmount).toBe(5);
    expect(cfg.maxAmount).toBe(2000);
  });
});

describe('createTopupIntent', () => {
  const dto = { amountSar: 50, idempotencyKey: 'key-1' };

  it('403s when the flag is off', async () => {
    const svc = makeService(makeDb(), ENV_OFF);
    await expect(svc.createTopupIntent('user-1', dto)).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('inserts with scoped key + halalas when no prior intent exists', async () => {
    const db = makeDb({ intentRows: [] });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.idempotency_key).toBe('topup-intent:user-1:key-1');
    expect(res.publishableKey).toBe('pk_test_dummy_for_specs');
  });
  it('replays the ORIGINAL intent for a same-user retry', async () => {
    const db = makeDb({ intentRows: [{ ...INTENT_ROW, amount_halalas: 2500 }] });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.amount_halalas).toBe(2500);
  });
  it('409s when the key belongs to a DIFFERENT user (no row leak)', async () => {
    const db = makeDb({ intentRows: [{ ...INTENT_ROW, user_id: 'someone-else' }] });
    const svc = makeService(db, ENV_ON);
    await expect(svc.createTopupIntent('user-1', dto)).rejects.toBeInstanceOf(ConflictException);
  });
  it('serves the winner row on a unique-violation race (same user)', async () => {
    const db = makeDb({
      intentSelectQueue: [
        [], // idempotency-key replay check: no prior intent
        [], // t_eadbc741 (D4): resumable-intent select — nothing to resume
        [{ ...INTENT_ROW }], // race re-select: the winner's row
      ],
      insertThrowsUnique: true,
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', { amountSar: 50, idempotencyKey: 'key-1' });
    expect(res.intent.user_id).toBe('user-1');
    expect(res.intent.amount_halalas).toBe(5000);
  });
});

describe('verifyTopup', () => {
  const dto = { paymentId: 'pay_test1234567890', intentId: 'intent-1' };

  it('403s when the flag is off (never fetches Moyasar)', async () => {
    const svc = makeService(makeDb(), ENV_OFF);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it('404s when the intent does not belong to the caller', async () => {
    const db = makeDb({ intentRows: [] });
    const svc = makeService(db, ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toBeInstanceOf(NotFoundException);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it('404s when Moyasar does not know the payment', async () => {
    mockFetch.mockRejectedValue(new MoyasarHttpError(404, 'not found'));
    const svc = makeService(makeDb(), ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toBeInstanceOf(NotFoundException);
  });
  it('409 payment_not_paid when status is initiated — no credit (3DS still in flight, intent stays pending)', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, status: 'initiated' });
    const svc = makeService(makeDb(), ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toThrow(ConflictException);
  });
  it('409 amount_mismatch when the paid amount differs from the intent — no credit', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, amount: 9999 });
    const svc = makeService(makeDb(), ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toThrow(/amount_mismatch/);
  });
  it('409 currency_mismatch when the currency is not SAR', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, currency: 'USD' });
    const svc = makeService(makeDb(), ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toThrow(/currency_mismatch/);
  });
  it('409 payment_intent_mismatch when the payment is bound to a DIFFERENT intent (PR-Agent r1)', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, description: 'wallet-topup:other-intent' });
    const svc = makeService(makeDb(), ENV_ON);
    await expect(svc.verifyTopup('user-1', dto)).rejects.toThrow(/payment_intent_mismatch/);
  });
  it('P2-379: every verify-reject 409 body carries its stable machine code', async () => {
    const expectCode = async (
      payment: Record<string, unknown>,
      intentRows: unknown[] | undefined,
      code: string,
    ) => {
      mockFetch.mockResolvedValue(payment);
      // NB: makeDb defaults intentRows to [INTENT_ROW]; only pass the
      // override when the case needs a different queue (undefined here
      // would clobber the default via spread).
      const svc = makeService(
        makeDb(intentRows ? { intentRows } : {}),
        ENV_ON,
      );
      const err = await svc.verifyTopup('user-1', { paymentId: payment.id as string, intentId: 'intent-1' }).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      // PR #262 precedent: Nest serializes the object form, so getResponse()
      // exposes { message, code } — the PWA classifies on `code`, never text.
      expect((err as ConflictException).getResponse()).toMatchObject({ code });
      // Message text unchanged (deploy-skew fallback + log-greps keep working).
      expect((err as ConflictException).message).toContain(code);
    };
    await expectCode(
      { ...PAID_PAYMENT, status: 'initiated' },
      undefined,
      'payment_not_paid',
    );
    await expectCode(
      { ...PAID_PAYMENT, amount: 9999 },
      undefined,
      'amount_mismatch',
    );
    await expectCode(
      { ...PAID_PAYMENT, currency: 'USD' },
      undefined,
      'currency_mismatch',
    );
    await expectCode(
      { ...PAID_PAYMENT, description: 'wallet-topup:other-intent' },
      undefined,
      'payment_intent_mismatch',
    );
    await expectCode(
      { ...PAID_PAYMENT, id: 'pay_second0987654321' },
      [{ ...INTENT_ROW, status: 'credited', payment_id: 'pay_test1234567890' }],
      'topup_already_credited',
    );
  });
  it('credits in one tx on a matching paid payment and flips the intent', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const res = await svc.verifyTopup('user-1', dto);
    expect(res.credited).toBe(true);
    expect(res.alreadyCredited).toBe(false);
    expect(res.balance).toBe('150.00');
    expect(res.amountSar).toBe(50);
    expect(db.transaction).toHaveBeenCalledTimes(1);
  });
  it('replays alreadyCredited (no double credit) for a repeated verify', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({ txRows: [{ amount: '50.00', user_id: 'user-1', idempotency_key: 'topup:pay_test1234567890' }] });
    const svc = makeService(db, ENV_ON);
    const res = await svc.verifyTopup('user-1', dto);
    expect(res.alreadyCredited).toBe(true);
    expect(res.credited).toBe(false);
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

describe('verifyTopup — P2-282 one intent, one payment', () => {
  const CREDITED_INTENT = { ...INTENT_ROW, status: 'credited', payment_id: 'pay_test1234567890' };

  it('409 topup_already_credited for a DIFFERENT paid payment on a credited intent — no ledger row', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, id: 'pay_second0987654321' });
    const db = makeDb({ intentRows: [CREDITED_INTENT] });
    const svc = makeService(db, ENV_ON);
    const err = await svc.verifyTopup('user-1', { paymentId: 'pay_second0987654321', intentId: 'intent-1' }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toBe(
      'topup_already_credited: this top-up was already completed with a different payment — no money was credited',
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.committedLedgerInserts).toHaveLength(0);
  });

  it('replays alreadyCredited for the SAME payment on a credited intent (no re-credit)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({
      intentRows: [CREDITED_INTENT],
      txRows: [{ amount: '50.00', user_id: 'user-1', idempotency_key: 'topup:pay_test1234567890' }],
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.verifyTopup('user-1', { paymentId: 'pay_test1234567890', intentId: 'intent-1' });
    expect(res).toEqual({
      credited: false,
      alreadyCredited: true,
      balance: '150.00',
      paymentId: 'pay_test1234567890',
      amountSar: 50,
    });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('t_eadbc741 (D4): a SECOND paid payment on a credited intent strands NOISILY — Sentry alert fires', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, id: 'pay_second0987654321' });
    const db = makeDb({ intentRows: [CREDITED_INTENT] });
    const svc = makeService(db, ENV_ON);
    await expect(
      svc.verifyTopup('user-1', { paymentId: 'pay_second0987654321', intentId: 'intent-1' }),
    ).rejects.toThrow(/topup_already_credited/);
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      'Wallet top-up: second paid payment bound to an already-credited intent',
      expect.objectContaining({
        level: 'warning',
        tags: expect.objectContaining({ intentId: 'intent-1' }),
        extra: expect.objectContaining({
          creditedPaymentId: 'pay_test1234567890',
          refusedPaymentId: 'pay_second0987654321',
        }),
      }),
    );
  });

  it('the normal replay path stays SILENT (no Sentry noise on the healthy retry)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({
      intentRows: [CREDITED_INTENT],
      txRows: [{ amount: '50.00', user_id: 'user-1', idempotency_key: 'topup:pay_test1234567890' }],
    });
    const svc = makeService(db, ENV_ON);
    await svc.verifyTopup('user-1', { paymentId: 'pay_test1234567890', intentId: 'intent-1' });
    expect(mockCaptureMessage).not.toHaveBeenCalled();
  });

  it('rolls back and 409s topup_intent_race when the in-tx intent flip matches zero rows', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({ txUpdateIntentReturning: [] });
    const svc = makeService(db, ENV_ON);
    const err = await svc.verifyTopup('user-1', { paymentId: 'pay_test1234567890', intentId: 'intent-1' }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toBe(
      'topup_intent_race: intent state changed during verify — transaction rolled back',
    );
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.committedLedgerInserts).toHaveLength(0);
  });
});

describe('verifyTopup — sweep-expired (failed) intent heal (t_b8468d98)', () => {
  const FAILED_INTENT = { ...INTENT_ROW, status: 'failed' };
  const dto = { paymentId: 'pay_test1234567890', intentId: 'intent-1' };

  it('still credits a paid payment bound to a failed (sweep-expired) intent', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({ intentRows: [FAILED_INTENT] });
    const svc = makeService(db, ENV_ON);
    const res = await svc.verifyTopup('user-1', dto);
    expect(res.credited).toBe(true);
    expect(res.alreadyCredited).toBe(false);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.committedLedgerInserts).toHaveLength(1);
  });

  it('heals a failed intent on the replay path too (flipIntentCredited, no re-credit)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({
      intentRows: [{ ...FAILED_INTENT, payment_id: 'pay_test1234567890' }],
      txRows: [{ amount: '50.00', user_id: 'user-1', idempotency_key: 'topup:pay_test1234567890' }],
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.verifyTopup('user-1', dto);
    expect(res.credited).toBe(false);
    expect(res.alreadyCredited).toBe(true);
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

describe('verifyTopup — provider-terminal decline (t_eadbc741 D1)', () => {
  const dto = { paymentId: 'pay_test1234567890', intentId: 'intent-1' };
  const DECLINED_PAYMENT = { ...PAID_PAYMENT, status: 'failed', source: { type: 'creditcard', company: 'mada', message: 'insufficient funds' } };

  it('409 payment_failed_terminal + flips the intent failed AT ONCE (no 24h wait)', async () => {
    mockFetch.mockResolvedValue(DECLINED_PAYMENT);
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const err = await svc.verifyTopup('user-1', dto).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    // Stable machine code (P2-379 body shape): the PWA classifies on `code`.
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'payment_failed_terminal',
    });
    expect((err as ConflictException).message).toContain('payment_failed_terminal');
    // D1 core: the intent flip fired in the SAME request (direct UPDATE, no tx).
    expect(db.capturedUpdates).toEqual([
      { status: 'failed', updated_at: expect.any(Date) },
    ]);
    // No ledger insert — a declined payment never credits.
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.committedLedgerInserts).toHaveLength(0);
  });

  it("flip guard is status 'pending'-only — a credited intent is NEVER overwritten", async () => {
    mockFetch.mockResolvedValue(DECLINED_PAYMENT);
    const db = makeDb({ intentRows: [{ ...INTENT_ROW, status: 'credited', payment_id: 'pay_test1234567890' }] });
    const svc = makeService(db, ENV_ON);
    // Reachable shape: the SAME payment id re-verifies with Moyasar now
    // reporting it failed. The not-paid branch fires BEFORE the credited
    // replay check, so the flip runs — but its UPDATE is guarded to
    // status='pending', so a real DB matches zero rows and the credited
    // intent (its ledger row, its money truth) is never overwritten.
    const err = await svc.verifyTopup('user-1', dto).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'payment_failed_terminal',
    });
    const dialect = new PgDialect();
    const rendered = dialect.sqlToQuery(db.capturedUpdateWhereArgs[0] as SQL);
    expect(rendered.sql).toContain('"wallet_topup_intents"."status" =');
    expect(rendered.params).toContain('pending');
  });

  it('initiated (3DS in flight) NEVER flips the intent — legacy payment_not_paid stands', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, status: 'initiated' });
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const err = await svc.verifyTopup('user-1', dto).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain('payment_not_paid');
    expect(db.capturedUpdates).toHaveLength(0);
  });
});

describe('createTopupIntent — resumable intent (t_eadbc741 D4)', () => {
  const dto = { amountSar: 50, idempotencyKey: 'key-1' };

  it('RESUMES the newest pending payment-less same-amount intent via an ATOMIC CLAIM — no new row', async () => {
    const resumable = { ...INTENT_ROW, created_at: new Date() };
    const db = makeDb({
      intentRows: [], // idempotency-key check misses
      resumableRows: [resumable],
      insertIntentReturning: [{ ...INTENT_ROW }],
      claimResult: { rowCount: 1 },
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.id).toBe('intent-1');
    expect(res.intent.idempotency_key).toBe('topup-intent:user-1:key-1');
    expect(db.insertCalls).toBe(0);
    // The claim is a compare-and-swap on the key the session SAW (PR-Agent r1):
    // UPDATE ... WHERE id = X AND idempotency_key = <observed key>.
    expect(db.capturedUpdates).toEqual([
      { idempotency_key: 'topup-intent:user-1:key-1', updated_at: expect.any(Date) },
    ]);
    const dialect = new PgDialect();
    const { sql, params } = dialect.sqlToQuery(db.capturedUpdateWhereArgs[0] as SQL);
    expect(sql).toContain('"wallet_topup_intents"."id" =');
    expect(sql).toContain('"wallet_topup_intents"."idempotency_key" =');
    expect(params).toContain(resumable.idempotency_key);
    // The resume contract predicate (render-level guard, reconcile-spec pattern):
    // owner + pending + payment-less + same amount + age window.
    const { sql: whereSql, params: whereParams } = dialect.sqlToQuery(db.selectWhereArgs[1] as SQL);
    expect(whereSql).toContain('"wallet_topup_intents"."user_id" =');
    expect(whereSql).toContain('"wallet_topup_intents"."status" =');
    expect(whereParams).toContain('pending');
    expect(whereSql).toContain('"wallet_topup_intents"."payment_id" IS NULL');
    expect(whereSql).toContain('"wallet_topup_intents"."amount_halalas" =');
    expect(whereSql).toContain('"wallet_topup_intents"."created_at" >=');
  });

  it('LOSER of the claim race falls through and pins a FRESH intent', async () => {
    const resumable = { ...INTENT_ROW, created_at: new Date() };
    const db = makeDb({
      intentRows: [],
      resumableRows: [resumable],
      insertIntentReturning: [{ ...INTENT_ROW, id: 'intent-fresh' }],
      claimResult: { rowCount: 0 }, // another session claimed it mid-flight
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.id).toBe('intent-fresh');
    expect(db.insertCalls).toBe(1);
  });

  it('PR-Agent r2: a 23505 on the CLAIM itself falls through (no 500) and pins a fresh intent', async () => {
    const resumable = { ...INTENT_ROW, created_at: new Date() };
    const db2 = makeDb({
      intentRows: [],
      resumableRows: [resumable],
      insertIntentReturning: [{ ...INTENT_ROW, id: 'intent-fresh' }],
      claimResult: { rowCount: 1 },
    });
    const claimErr = new Error('unique violation') as Error & { code: string; constraint: string };
    claimErr.code = '23505';
    claimErr.constraint = 'wallet_topup_intents_idempotency_key_unique';
    const originalUpdate = (db2 as { update: () => unknown }).update;
    let updateCalls = 0;
    (db2 as { update: () => unknown }).update = () => {
      updateCalls += 1;
      if (updateCalls === 1) throw claimErr; // the claim UPDATE 23505s (concurrent same-key session won)
      return originalUpdate();
    };
    const svc2 = makeService(db2, ENV_ON);
    const res2 = await svc2.createTopupIntent('user-1', dto);
    expect(res2.intent.id).toBe('intent-fresh'); // fresh pin, no 500
    expect(db2.insertCalls).toBe(1);
  });

  it('LOSER with the SAME key is served the winner row (unique-violation recovery intact)', async () => {
    const resumable = { ...INTENT_ROW, created_at: new Date() };
    const db = makeDb({
      intentRows: [],
      resumableRows: [resumable],
      insertIntentReturning: [{ ...INTENT_ROW }],
      insertThrowsUnique: true,
      claimResult: { rowCount: 0 },
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    // The loser's insert throws 23505 on the SAME key → the existing race
    // recovery re-selects and serves the winner's row.
    expect(res.intent.id).toBe('intent-1');
    expect(res.intent.idempotency_key).toBe('topup-intent:user-1:key-1');
  });

  it('pins a FRESH intent when nothing resumable exists (insert fires)', async () => {
    const db = makeDb({
      intentRows: [],
      resumableRows: [],
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.status).toBe('pending');
    expect(db.insertCalls).toBe(1);
  });

  it('does NOT resume a paid-bound intent (payment_id IS NULL guard)', async () => {
    const db = makeDb({
      intentRows: [],
      resumableRows: [], // real DB excludes paid-bound rows via the predicate
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.createTopupIntent('user-1', dto);
    expect(res.intent.id).toBe('intent-1'); // freshly pinned
    expect(db.insertCalls).toBe(1);
    expect(db.selectWhereArgs.length).toBeGreaterThanOrEqual(2);
  });
});

describe('creditFromWebhook — F2 (run #223): webhook credit entry', () => {
  it('credits a paid payment by description binding — user comes from the intent row (no JWT)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const res = await svc.creditFromWebhook('intent-1', 'pay_test1234567890');
    expect(res).toEqual({
      credited: true,
      alreadyCredited: false,
      balance: '150.00',
      paymentId: 'pay_test1234567890',
      amountSar: 50,
    });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.committedLedgerInserts).toHaveLength(1);
  });

  it('404 NotFoundException for an unknown intent (controller surfaces 2xx, no Moyasar retry)', async () => {
    const db = makeDb({ intentRows: [] });
    const svc = makeService(db, ENV_ON);
    await expect(svc.creditFromWebhook('intent-404', 'pay_1')).rejects.toBeInstanceOf(NotFoundException);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('404 when Moyasar does not know the payment', async () => {
    mockFetch.mockRejectedValue(new MoyasarHttpError(404, 'not found'));
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    await expect(svc.creditFromWebhook('intent-1', 'pay_missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('409 payment_intent_mismatch when the payment is bound to a DIFFERENT intent', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, description: `${WEBHOOK_INTENT_DESC_PREFIX}intent-OTHER` });
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const err = await svc.creditFromWebhook('intent-1', 'pay_test1234567890').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toBe(
      'payment_intent_mismatch: this payment was not created for this top-up intent — no money was credited',
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.committedLedgerInserts).toHaveLength(0);
  });

  it('409 payment_not_paid when the webhook says paid but Moyasar disagrees (no money action)', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, status: 'pending' });
    const db = makeDb();
    const svc = makeService(db, ENV_ON);
    const err = await svc.creditFromWebhook('intent-1', 'pay_test1234567890').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(String((err as ConflictException).message)).toContain('payment_not_paid');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('403 when no Moyasar secret key is configured', async () => {
    const db = makeDb();
    const svc = makeService(db, { ...ENV_ON, MOYASAR_SECRET_KEY_TEST: undefined });
    await expect(svc.creditFromWebhook('intent-1', 'pay_1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('403 when WALLET_TOPUP_ENABLED=false even with the webhook flag on (Reviewer A run-#223: fail-closed parity)', async () => {
    const db = makeDb();
    const svc = makeService(db, { ...ENV_ON, WALLET_TOPUP_ENABLED: undefined });
    await expect(svc.creditFromWebhook('intent-1', 'pay_1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('replays alreadyCredited for the same payment (webhook retry after lost 2xx)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({
      intentRows: [{ ...INTENT_ROW, status: 'credited', payment_id: 'pay_test1234567890' }],
      txRows: [{ amount: '50.00', user_id: 'user-1', idempotency_key: 'topup:pay_test1234567890' }],
    });
    const svc = makeService(db, ENV_ON);
    const res = await svc.creditFromWebhook('intent-1', 'pay_test1234567890');
    expect(res).toEqual({
      credited: false,
      alreadyCredited: true,
      balance: '150.00',
      paymentId: 'pay_test1234567890',
      amountSar: 50,
    });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('refuses a SECOND different paid payment on a credited intent (P2-282 via webhook)', async () => {
    mockFetch.mockResolvedValue({ ...PAID_PAYMENT, id: 'pay_second0987654321' });
    const db = makeDb({ intentRows: [{ ...INTENT_ROW, status: 'credited', payment_id: 'pay_test1234567890' }] });
    const svc = makeService(db, ENV_ON);
    const err = await svc.creditFromWebhook('intent-1', 'pay_second0987654321').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(String((err as ConflictException).message)).toContain('topup_already_credited');
    expect(db.committedLedgerInserts).toHaveLength(0);
  });

  it('credits a failed (sweep-expired) intent — same heal as verify (t_b8468d98)', async () => {
    mockFetch.mockResolvedValue(PAID_PAYMENT);
    const db = makeDb({ intentRows: [{ ...INTENT_ROW, status: 'failed' }] });
    const svc = makeService(db, ENV_ON);
    const res = await svc.creditFromWebhook('intent-1', 'pay_test1234567890');
    expect(res.credited).toBe(true);
    expect(db.committedLedgerInserts).toHaveLength(1);
  });
});
