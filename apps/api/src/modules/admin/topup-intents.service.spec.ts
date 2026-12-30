import { PgDialect } from 'drizzle-orm/pg-core';
import { SQL, sql } from 'drizzle-orm';
import { AdminTopupIntentsService, halalasToSarString } from './topup-intents.service';
import { ListTopupIntentsDto } from './dto/list-topup-intents.dto';
import { AuditService } from './audit.service';
import { WalletTopupService } from '../wallet/wallet.topup.service';
import { WalletReconcileService } from '../wallet/wallet.reconcile.service';

/**
 * P2-529 (run #303) service pins:
 * - money reaches the console as EXACT decimal strings (P2-4 class);
 * - the list SQL is additive-filtered, whitelist-sorted, and never leaks a
 *   foreign sort key (drizzle renders values as $n placeholders — the params
 *   array carries the bound values);
 * - the verify path delegates to WalletTopupService.verifyTopup with the
 *   INTENT OWNER's id (admin id never rides the ownership join) and audit-
 *   logs actor + before/after;
 * - reconcile delegates to the existing sweep (outcome verbatim) + audit.
 *
 * P2-530 (run #304) adds:
 * - createdFrom/createdTo render ADDITIVE Riyadh-day conditions
 *   (AT TIME ZONE cast — never a session-TZ-anchored bare date compare);
 * - reconcile's audit carries a truthful `before: { pending: n }`.
 */
describe('P2-529 — AdminTopupIntentsService', () => {
  const dialect = new PgDialect();
  const render = (q: SQL) => dialect.sqlToQuery(q);

  const intentRow = {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    amount_halalas: 5000,
    currency: 'SAR',
    status: 'pending',
    payment_id: null,
    created_at: new Date('2026-12-29T10:00:00Z'),
    updated_at: new Date('2026-12-29T10:00:00Z'),
    user_name: 'Player One',
    user_phone: '+966****0001',
  };

  function makeService(opts: {
    executeRows?: unknown[][];
    verifyResult?: {
      credited: boolean;
      alreadyCredited: boolean;
      paymentId: string;
      amountSar: number;
    };
    reconcileOutcome?: {
      scanned: number;
      credited: number;
      skipped: number;
      failed: number;
      agedOut: number;
      expired: number;
    };
  } = {}) {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      execute: (q: SQL) => {
        executed.push(render(q));
        const next = opts.executeRows?.length ? opts.executeRows.shift()! : [];
        return Promise.resolve(next);
      },
    };
    const auditCalls: unknown[] = [];
    const audit = {
      log: (e: unknown) => {
        auditCalls.push(e);
        return Promise.resolve();
      },
    } as unknown as AuditService;

    const topupCalls: unknown[][] = [];
    const topup = {
      verifyTopup: (...a: unknown[]) => {
        topupCalls.push(a);
        return Promise.resolve(
          opts.verifyResult ?? {
            credited: true,
            alreadyCredited: false,
            paymentId: '94924fcf-64c5-4b0f-9472-eed05cae5ee2',
            amountSar: 50,
          },
        );
      },
    } as unknown as WalletTopupService;

    const reconcile = {
      reconcileOnce: () =>
        Promise.resolve(
          opts.reconcileOutcome ?? {
            scanned: 3,
            credited: 1,
            skipped: 2,
            failed: 0,
            agedOut: 1,
            expired: 1,
          },
        ),
    } as unknown as WalletReconcileService;

    const svc = new AdminTopupIntentsService(db as never, audit, topup, reconcile);
    return { svc, executed, auditCalls, topupCalls };
  }

  it('halalasToSarString is exact integer math (no float artifacts)', () => {
    expect(halalasToSarString(5000)).toBe('50.00');
    expect(halalasToSarString(5)).toBe('0.05');
    expect(halalasToSarString(0)).toBe('0.00');
    expect(halalasToSarString(199999)).toBe('1999.99');
    expect(halalasToSarString(123456789)).toBe('1234567.89');
  });

  it('list renders additive filters + whitelisted sort + pagination', async () => {
    const { svc, executed } = makeService({
      executeRows: [[intentRow], [{ total: 1 }]],
    });
    const dto = new ListTopupIntentsDto();
    dto.status = 'pending';
    dto.userId = '22222222-2222-4222-8222-222222222222';
    dto.sortBy = 'amount';
    dto.dir = 'asc';
    dto.page = 2;
    dto.perPage = 20;
    const res = await svc.list(dto);
    const listSql = executed[0].sql;
    expect(listSql).toContain('FROM wallet_topup_intents i');
    expect(listSql).toContain('LEFT JOIN users u');
    expect(listSql).toContain('i.status =');
    expect(listSql).toContain('i.user_id =');
    // Drizzle renders bound values as $n placeholders — LIMIT/OFFSET ride
    // params too ($3/$4).
    expect(listSql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
    // Drizzle renders bound values as $n placeholders — the params array
    // carries the filter values.
    expect(executed[0].params).toContain('pending');
    expect(executed[0].params).toContain('22222222-2222-4222-8222-222222222222');
    // Whitelisted amount sort renders an ORDER BY on amount_halalas.
    expect(listSql.toUpperCase()).toContain('ORDER BY');
    expect(listSql).toContain('amount_halalas');
    expect(res.total).toBe(1);
    expect(res.hasMore).toBe(false);
    expect(res.items[0].amountSar).toBe('50.00');
    expect(res.items[0].amountHalalas).toBe(5000);
    expect(res.items[0].userName).toBe('Player One');
  });

  it('unknown sort key falls back to the default order (whitelist enforced)', async () => {
    const { svc, executed } = makeService({ executeRows: [[], [{ total: 0 }]] });
    const dto = new ListTopupIntentsDto();
    dto.sortBy = 'id; DROP TABLE users;--';
    await svc.list(dto);
    const listSql = executed[0].sql;
    expect(listSql).not.toContain('DROP');
    expect(listSql).toContain('i.created_at');
  });

  it('P2-530: date range renders ADDITIVE Riyadh-day conditions with bound params', async () => {
    const { svc, executed } = makeService({ executeRows: [[], [{ total: 0 }]] });
    const dto = new ListTopupIntentsDto();
    dto.createdFrom = '2026-12-29';
    dto.createdTo = '2026-12-30';
    await svc.list(dto);
    const listSql = executed[0].sql;
    // Both boundaries present, each with the explicit AT TIME ZONE cast
    // (never a bare timestamptz-vs-date compare — that anchors to the
    // SESSION timezone, UTC on the server, and silently shifts the window).
    expect(listSql).toContain('AT TIME ZONE');
    expect(listSql).toContain('>= $');
    expect(listSql).toContain('< $');
    // Params carry the two date literals as bound values ($n), never inline.
    expect(executed[0].params).toContain('2026-12-29');
    expect(executed[0].params).toContain('2026-12-30');
    expect(executed[0].params).toContain('Asia/Riyadh');
    // No junk can ride the SQL text itself.
    expect(listSql).not.toContain('2026-12-29');
    expect(listSql).not.toContain('2026-12-30');
    // Additive: the base predicate stays intact (no WHERE-less short-circuit,
    // still one WHERE clause with the ANDed conditions).
    expect(listSql).toContain('WHERE');
    expect((listSql.match(/WHERE/g) ?? []).length).toBe(1);
  });

  it('P2-530: absent dates render the exact legacy SQL (no stray conditions)', async () => {
    const { svc, executed } = makeService({ executeRows: [[], [{ total: 0 }]] });
    const dto = new ListTopupIntentsDto();
    await svc.list(dto);
    const listSql = executed[0].sql;
    expect(listSql).not.toContain('AT TIME ZONE');
    expect(listSql).toContain('ORDER BY');
  });

  it('P2-530: calendar-invalid dates clean-409 instead of a PG ::date 500 (PR-Agent r1)', async () => {
    // @IsISO8601() (non-strict) accepts `2026-02-30` — the service-level wall
    // must reject it BEFORE the SQL template reaches Postgres. Status 409 =
    // ConflictException, the file's convention for unsupported filter values
    // (same as the status/userId rechecks).
    const { svc } = makeService();
    const dto = new ListTopupIntentsDto();
    dto.createdFrom = '2026-02-30';
    await expect(svc.list(dto)).rejects.toMatchObject({ status: 409 });
    const dto2 = new ListTopupIntentsDto();
    dto2.createdTo = '2026-13-01';
    await expect(svc.list(dto2)).rejects.toMatchObject({ status: 409 });
    // A real date passes the wall and renders the additive condition.
    const ok = makeService({ executeRows: [[], [{ total: 0 }]] });
    const dto3 = new ListTopupIntentsDto();
    dto3.createdFrom = '2026-02-28';
    await ok.svc.list(dto3);
    expect(ok.executed[0].sql).toContain('AT TIME ZONE');
  });

  it('findOne maps the full row and 404s unknown ids', async () => {
    const { svc } = makeService({ executeRows: [[intentRow]] });
    const row = await svc.findOne(intentRow.id);
    expect(row.status).toBe('pending');
    expect(row.userPhone).toBe('+966****0001');
    const missing = makeService({ executeRows: [[]] });
    await expect(missing.svc.findOne(intentRow.id)).rejects.toMatchObject({ status: 404 });
  });

  it('verify delegates to verifyTopup with the OWNER id and audit-logs the actor', async () => {
    // executeRows: [verify findOne, post-verify re-read, (none left)]
    const { svc, topupCalls, auditCalls } = makeService({
      executeRows: [[intentRow], [{ ...intentRow, status: 'credited', payment_id: '94924fcf-64c5-4b0f-9472-eed05cae5ee2' }]],
    });
    const out = await svc.verify(
      intentRow.id,
      'admin-33333333-3333-4333-8333-333333333333',
      { paymentId: '94924fcf-64c5-4b0f-9472-eed05cae5ee2' },
      '10.0.0.8',
    );
    expect(topupCalls.length).toBe(1);
    // OWNER id — not the admin id — rides the ownership join.
    expect(topupCalls[0][0]).toBe('22222222-2222-4222-8222-222222222222');
    expect(topupCalls[0][1]).toEqual({
      intentId: intentRow.id,
      paymentId: '94924fcf-64c5-4b0f-9472-eed05cae5ee2',
    });
    expect(out.credited).toBe(true);
    expect(out.amountSar).toBe('50.00');
    expect(auditCalls.length).toBe(1);
    expect((auditCalls[0] as { action: string }).action).toBe('topup_intent.verify');
    expect((auditCalls[0] as { adminId: string }).adminId).toBe(
      'admin-33333333-3333-4333-8333-333333333333',
    );
    // PR-Agent r3: after-state re-read AFTER the mutation — records the row's
    // REAL post-verify status, not the stale pre-read assumption.
    expect(((auditCalls[0] as { after: { status: string } }).after).status).toBe('credited');
  });

  it('reconcile returns the sweep outcome verbatim and audit-logs it', async () => {
    // P2-530: the pre-count query runs FIRST, then the sweep — executeRows
    // feeds them in order: [pending count, (sweep consumes none)].
    const { svc, auditCalls, executed } = makeService({
      executeRows: [[{ n: 4 }]],
    });
    const out = await svc.reconcile('admin-33333333-3333-4333-8333-333333333333', null);
    expect(out).toEqual({ scanned: 3, credited: 1, skipped: 2, failed: 0, agedOut: 1, expired: 1 });
    expect(auditCalls.length).toBe(1);
    expect((auditCalls[0] as { action: string }).action).toBe('topup_intents.reconcile');
    // P2-530: truthful pre-state — the audit's `before` carries the pending
    // count measured BEFORE the sweep (parity with verify()'s before/after).
    expect((auditCalls[0] as { before: { pending: number } }).before).toEqual({ pending: 4 });
    // Pre-count SQL is a parameterized count on the intents table.
    expect(executed[0].sql).toContain('count(*)');
    expect(executed[0].sql).toContain('wallet_topup_intents');
    expect(executed[0].params).toContain('pending');
  });

  it('P2-530: reconcile survives an empty count row with pending=0 (fail-safe)', async () => {
    const { svc, auditCalls } = makeService({ executeRows: [[]] });
    await svc.reconcile('admin-33333333-3333-4333-8333-333333333333', null);
    expect((auditCalls[0] as { before: { pending: number } }).before).toEqual({ pending: 0 });
  });
});
