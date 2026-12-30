import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { SQL, and, eq, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import { wallet_topup_intents, users } from '../../database/schema';
import { whitelistedOrderBy } from '../../common/utils/sort';
import { ListTopupIntentsDto, AdminVerifyTopupDto } from './dto/list-topup-intents.dto';
import { AuditService } from './audit.service';
import {
  WalletTopupService,
} from '../wallet/wallet.topup.service';
import {
  WalletReconcileService,
  ReconcileOutcome,
} from '../wallet/wallet.reconcile.service';

type DB = PostgresJsDatabase<typeof schema>;

/** Exact-decimal SAR string, e.g. "50.00" — integer halalas math, never float. */
export function halalasToSarString(halalas: number): string {
  const sign = halalas < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(halalas));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Row shape served to the admin console (all money as EXACT strings — P2-4). */
export interface AdminTopupIntentRow {
  id: string;
  userId: string;
  userName: string | null;
  userPhone: string | null;
  amountHalalas: number;
  amountSar: string;
  currency: string;
  status: string;
  paymentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminVerifyOutcome {
  credited: boolean;
  alreadyCredited: boolean;
  intentId: string;
  paymentId: string;
  amountSar: string;
}

/**
 * P2-529 (run #303): the admin wallet top-up/reconciliation surface.
 *
 * The reconcile sweep's aged-out alert (P2-314) tells ops to "reconcile
 * manually via the admin wallet view" — this service IS that view. It adds
 * ZERO new credit paths: verification delegates to the EXISTING guarded
 * WalletTopupService.verifyTopup (binding/amount/currency/replay/in-tx-flip
 * guards preserved verbatim), and the sweep trigger delegates to the EXISTING
 * WalletReconcileService.reconcileOnce (re-entrancy guard intact).
 */
@Injectable()
export class AdminTopupIntentsService {
  /** Riyadh is +03 fixed (no DST) — used for the P2-530 date-window boundary. */
  private static readonly RIYADH_TZ = 'Asia/Riyadh';

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly audit: AuditService,
    private readonly topup: WalletTopupService,
    private readonly reconcileService: WalletReconcileService,
  ) {}

  private static readonly STATUS_ALLOW = ['pending', 'credited', 'failed'];

  async list(dto: ListTopupIntentsDto): Promise<{
    items: AdminTopupIntentRow[];
    total: number;
    page: number;
    perPage: number;
    hasMore: boolean;
  }> {
    const page = dto.page ?? 1;
    const perPage = dto.perPage ?? 20;
    const conds: SQL[] = [];
    if (dto.status) {
      // Whitelist-checked by the DTO (IsIn) — belt-and-braces here so the SQL
      // template can never carry a foreign status even if a caller bypasses
      // the DTO wall.
      if (!AdminTopupIntentsService.STATUS_ALLOW.includes(dto.status)) {
        throw new ConflictException('Unsupported status filter');
      }
      conds.push(sql`i.status = ${dto.status}`);
    }
    if (dto.userId) {
      // Symmetric with the status recheck: the DTO wall (@IsUUID) is the real
      // gate — this shape recheck keeps the SQL template safe even if a
      // future in-process caller bypasses the DTO (PR-Agent r4 symmetry).
      if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(dto.userId)) {
        throw new ConflictException('userId must be a uuid');
      }
      conds.push(sql`i.user_id = ${dto.userId}`);
    }
    if (dto.createdFrom || dto.createdTo) {
      // ── P2-530 (run #304): belt-and-braces DATE wall ─────────────────────
      // PR-Agent r1 (PR #431) MINOR — REAL: `@IsISO8601()` (non-strict)
      // accepts format-valid but CALENDAR-INVALID strings (`2026-02-30`),
      // which pass the DTO and then 500 on Postgres' `::date` cast. Same
      // posture AND status as the status/userId rechecks above
      // (ConflictException = 409, this service's convention for unsupported
      // filter values): the DTO wall is the primary gate; this recheck keeps
      // the endpoint clean-4xx even if a caller bypasses the DTO or
      // validation config drifts. Strict YYYY-MM-DD shape + a real-calendar
      // round-trip (Date constructed from the parts must map back to the
      // same Y/M/D) reject `2026-02-30` and full datetime strings alike.
      const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
      const isRealCalendarDate = (value: string): boolean => {
        if (!DATE_SHAPE.test(value)) return false;
        const [y, m, d] = value.split('-').map(Number);
        const parsed = new Date(Date.UTC(y, m - 1, d));
        return (
          parsed.getUTCFullYear() === y &&
          parsed.getUTCMonth() === m - 1 &&
          parsed.getUTCDate() === d
        );
      };
      if (dto.createdFrom && !isRealCalendarDate(dto.createdFrom)) {
        throw new ConflictException('createdFrom must be a real calendar date (YYYY-MM-DD)');
      }
      if (dto.createdTo && !isRealCalendarDate(dto.createdTo)) {
        throw new ConflictException('createdTo must be a real calendar date (YYYY-MM-DD)');
      }
    }
    // ── P2-530 (run #304): created-at range forensics ──────────────────────
    // ADDITIVE AND conditions only (venue-feed additive rule — never
    // short-circuit the base predicate). Dates are ISO-8601 DATE strings
    // (DTO-walled); the intent column is timestamptz. Riyadh is +03 fixed
    // (no DST), so "Riyadh calendar day" boundaries are computed by casting
    // the timestamptz to `date` in Riyadh local time: `(i.created_at AT TIME
    // ZONE 'Asia/Riyadh')::date`. A bare DATE-literal comparison against a
    // timestamptz would silently anchor to the SESSION timezone (UTC on the
    // server) — the explicit AT TIME ZONE cast makes the day boundary
    // deterministic regardless of server timezone. createdFrom is INCLUSIVE
    // of its day; createdTo EXCLUSIVE (a same-day range returns exactly one
    // Riyadh day).
    if (dto.createdFrom) {
      conds.push(
        sql`(i.created_at AT TIME ZONE ${AdminTopupIntentsService.RIYADH_TZ})::date >= ${dto.createdFrom}::date`,
      );
    }
    if (dto.createdTo) {
      conds.push(
        sql`(i.created_at AT TIME ZONE ${AdminTopupIntentsService.RIYADH_TZ})::date < ${dto.createdTo}::date`,
      );
    }
    const where = conds.length ? sql`WHERE ${and(...conds)}` : sql``;
    const orderBy = whitelistedOrderBy(
      dto.sortBy,
      dto.dir,
      { created_at: sql`i.created_at`, amount: sql`i.amount_halalas` },
      sql`i.created_at`,
      'desc',
    );

    const rows = (await this.db.execute(sql`
      SELECT
        i.id, i.user_id, i.amount_halalas, i.currency, i.status,
        i.payment_id, i.created_at, i.updated_at,
        u.full_name AS user_name, u.phone AS user_phone
      FROM wallet_topup_intents i
      LEFT JOIN users u ON u.id = i.user_id
      ${where}
      ORDER BY ${orderBy}
      LIMIT ${perPage} OFFSET ${(page - 1) * perPage}
    `)) as unknown as Array<Record<string, unknown>>;

    const countRes = (await this.db.execute(sql`
      SELECT count(*)::int AS total
      FROM wallet_topup_intents i
      ${where}
    `)) as unknown as Array<{ total: number }>;

    const total = countRes[0]?.total ?? 0;
    const items = (rows ?? []).map((r) => this.mapRow(r));
    return { items, total, page, perPage, hasMore: page * perPage < total };
  }

  async findOne(id: string): Promise<AdminTopupIntentRow> {
    const rows = (await this.db.execute(sql`
      SELECT
        i.id, i.user_id, i.amount_halalas, i.currency, i.status,
        i.payment_id, i.created_at, i.updated_at,
        u.full_name AS user_name, u.phone AS user_phone
      FROM wallet_topup_intents i
      LEFT JOIN users u ON u.id = i.user_id
      WHERE i.id = ${id}
      LIMIT 1
    `)) as unknown as Array<Record<string, unknown>>;
    if (!rows || rows.length === 0) {
      throw new NotFoundException('Top-up intent not found');
    }
    return this.mapRow(rows[0]);
  }

  /**
   * Admin verify-by-paymentId. Delegates to the player-path verifyTopup with
   * the intent's OWNER id (NOT the admin's) — the ownership join then passes
   * trivially and every payment guard still runs. Never opens a second
   * credit path.
   */
  async verify(
    id: string,
    adminId: string,
    dto: AdminVerifyTopupDto,
    ip: string | null,
  ): Promise<AdminVerifyOutcome> {
    const intent = await this.findOne(id);
    const result = await this.topup.verifyTopup(intent.userId, {
      intentId: intent.id,
      paymentId: dto.paymentId,
    });
    // PR-Agent r3 (PR #430): the pre-read `intent` can go stale between
    // findOne and the guarded verify (concurrent admin verify or a reconcile
    // sweep landing in between) — re-read AFTER the mutation so the audit
    // after-state records what the row ACTUALLY became, not what we assumed.
    const afterRow = await this.findOne(id);
    await this.audit.log({
      adminId,
      action: 'topup_intent.verify',
      entityType: 'wallet_topup_intent',
      entityId: intent.id,
      before: { status: intent.status, paymentId: intent.paymentId },
      after: {
        status: afterRow.status,
        paymentId: result.paymentId,
        amountSar: intent.amountSar,
      },
      ip,
    });
    return {
      credited: result.credited,
      alreadyCredited: result.alreadyCredited,
      intentId: intent.id,
      paymentId: result.paymentId,
      // Exact string from the intent row (the guard proved result.amount ==
      // intent amount; re-deriving from the float would break P2-4 exactness).
      amountSar: intent.amountSar,
    };
  }

  async reconcile(adminId: string, ip: string | null): Promise<ReconcileOutcome> {
    // P2-530 (run #304): truthful pre-state parity with verify()'s audit
    // (Reviewer B #304). The sweep moves pending rows (expire → 'failed');
    // the audit's `before` records HOW MANY pending intents existed when the
    // admin fired the sweep, so an audit reader can see what the sweep acted
    // on. The count query is parameterized and additive-safe (no predicate).
    const pendingBefore = (await this.db.execute(
      sql`SELECT count(*)::int AS n FROM wallet_topup_intents WHERE status = ${'pending'}`,
    )) as unknown as Array<{ n: number }>;
    const outcome = await this.reconcileService.reconcileOnce();
    await this.audit.log({
      adminId,
      action: 'topup_intents.reconcile',
      entityType: 'wallet_topup_intents',
      entityId: null,
      before: { pending: pendingBefore[0]?.n ?? 0 },
      after: outcome,
      ip,
    });
    return outcome;
  }

  private mapRow(r: Record<string, unknown>): AdminTopupIntentRow {
    const createdAt = r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at));
    const updatedAt = r.updated_at instanceof Date ? r.updated_at : new Date(String(r.updated_at));
    return {
      id: String(r.id),
      userId: String(r.user_id),
      userName: r.user_name == null ? null : String(r.user_name),
      userPhone: r.user_phone == null ? null : String(r.user_phone),
      amountHalalas: Number(r.amount_halalas),
      amountSar: halalasToSarString(Number(r.amount_halalas)),
      currency: String(r.currency ?? 'SAR'),
      status: String(r.status),
      paymentId: r.payment_id == null ? null : String(r.payment_id),
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    };
  }
}
