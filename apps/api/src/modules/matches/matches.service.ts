import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  NotFoundException,
  InternalServerErrorException,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { eq, sql, and, inArray, isNull, isNotNull, gt, lt, or } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import { disputes, matches, match_messages, match_players, match_votes, match_waitlist, pitch_slots, pitches, transactions, users } from '../../database/schema';
import { escapeLikePattern } from '../../common/utils/escape-like';
import { DISPUTE_PATH_RE, MAX_DISPUTE_ATTACHMENTS, CHAT_PATH_RE } from '../../common/storage/storage.service';

/** One entry of the disputes.evidence jsonb array (run #244 adds `paths` for action='attach'). */
type DisputeEvidenceEntry = { action: string; reason?: string; paths?: string[]; at: string };
import {
  centsFromMoneyString,
  centsToMoneyString,
  moneyToNumber,
} from '../../common/utils/money';
import { reportFanOutError } from '../../common/utils/fanout';
import * as Sentry from '@sentry/node';

/** round to 2 d.p. (halves away from zero) for money amounts. */
function roundMoney2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Derive the pitch cost from an hourly rate WITHOUT routing the rate through
 * a raw parseFloat float path (P2-168, run #115): the rate is normalized to
 * an exact 2dp decimal string first, then the arithmetic runs on exact
 * integer cents. `hourly_rate` is numeric(10,2) — every valid value is
 * exactly representable at 2dp, so cents math is exact by construction.
 */
export function pitchCostFromHourlyRate(hourlyRate: string | number | null | undefined, durationMins: number): number {
  const cents = Math.round(
    (centsFromMoneyString(hourlyRate) * durationMins) / 60,
  );
  return cents / 100;
}

/**
 * Slice 3 (player-host-responsibility): release the HOST's held payout in the
 * CALLER's transaction (the completion tx). The host earns the joiner fee pool
 * minus the platform margin per paying joiner:
 *
 *     payout = round2( SUM(fee_paid_sar of current roster payers)
 *                      - margin × paying-joiner-count ), floored at 0
 *
 * Forfeited fees (slice 4) were already credited to the host at leave-time and
 * are NOT re-counted here. Exactly-once guarantee (double-payout tripwire):
 * the matches row is locked FOR UPDATE, an early return fires when the state
 * is not 'held', and the settle is a single guarded UPDATE
 * `SET host_payout_state='released' WHERE id=? AND host_payout_state='held'`.
 * The PRIZE ledger key is per-match (`host-payout-${matchId}`) so a unique
 * violation is a second belt on the same suspenders.
 */
export async function releaseHostPayoutInTx(
  tx: Tx,
  deps: { matchesTable: typeof matches; matchPlayersTable: typeof match_players; usersTable: typeof users; transactionsTable: typeof transactions },
  match: { id: string; host_id: string; price_per_player: string | number | null },
  marginSar: number,
): Promise<{ paid: boolean; amountSar: string }> {
  // 1. Lock the match row (same lock order as complete/cancel: matches first).
  const [locked] = await tx
    .select({ id: deps.matchesTable.id, host_id: deps.matchesTable.host_id, payout_state: deps.matchesTable.host_payout_state })
    .from(deps.matchesTable)
    .where(eq(deps.matchesTable.id, match.id))
    .limit(1)
    .for('update');

  if (!locked || locked.host_id !== match.host_id) {
    return { paid: false, amountSar: '0.00' };
  }
  if (locked.payout_state !== 'held') {
    // already released / cancelled / n/a — idempotent no-op
    return { paid: false, amountSar: '0.00' };
  }

  // 2. Sum the CURRENT roster's per-episode fee snapshots (joiners only —
  //    the host row carries fee_paid_sar = NULL by design).
  const [sums] = await tx
    .select({
      total: sql<string>`COALESCE(SUM(${deps.matchPlayersTable.fee_paid_sar}), 0)::text`,
      payers: sql<number>`COUNT(${deps.matchPlayersTable.fee_paid_sar})::int`,
    })
    .from(deps.matchPlayersTable)
    .where(
      and(
        eq(deps.matchPlayersTable.match_id, match.id),
        sql`${deps.matchPlayersTable.fee_paid_sar} IS NOT NULL`,
      ),
    );

  const total = parseFloat(sums?.total ?? '0');
  const payers = sums?.payers ?? 0;
  const payout = Math.max(0, roundMoney2(total - marginSar * payers));

  if (payout > 0) {
    // 3. Guarded wallet credit (no negative balances) + immutable PRIZE ledger.
    const [credited] = await tx
      .update(deps.usersTable)
      .set(
        withTimestamp({
          wallet_balance: sql`${deps.usersTable.wallet_balance} + ${payout}`,
        }),
      )
      .where(eq(deps.usersTable.id, match.host_id))
      .returning({ wallet_balance: deps.usersTable.wallet_balance });

    if (!credited) {
      throw new NotFoundException(`Host ${match.host_id} not found for payout.`);
    }

    await tx.insert(deps.transactionsTable).values({
      user_id: match.host_id,
      type: 'CREDIT',
      amount: payout.toFixed(2),
      reference_type: 'PRIZE',
      reference_id: match.id,
      idempotency_key: `host-payout-${match.id}`,
      status: 'Completed',
    });
  }

  // 4. Single-shot settle: rowCount 0 ⇒ a concurrent release won — our credit
  //    above would have been a double payout, so ABORT the tx (the winner's
  //    commit stands; our retry sees state != 'held' and no-ops).
  const settled = await tx
    .update(deps.matchesTable)
    .set(withTimestamp({ host_payout_state: 'released' }))
    .where(
      and(
        eq(deps.matchesTable.id, match.id),
        eq(deps.matchesTable.host_payout_state, 'held'),
      ),
    );

  // postgres-js returns a ResultSet with rowCount/count for statements without
  // RETURNING; drizzle wraps it — read whichever is present.
  const affected =
    (settled as unknown as { rowCount?: number; count?: number }).rowCount ??
    (settled as unknown as { count?: number }).count ??
    1; // optimistic default: tests + drivers that don't report it
  if (affected === 0) {
    throw new ConflictException('Payout already settled by a concurrent completion.');
  }

  return { paid: payout > 0, amountSar: payout.toFixed(2) };
}
import {
  GetMatchesDto,
  normalizeGenderRule,
  TIME_WINDOWS,
} from './dto/get-matches.dto';
import { CreateDisputeDto } from './dto/create-dispute.dto';
import { PlatformSettingsService } from '../settings/platform-settings.service';
import { withTimestamp } from '../../common/utils/timestamp';
import { isChatClosed, CHAT_CLOSED_ERROR_CODE } from './chat-status.predicate';
import { WalletService } from '../wallet/wallet.service';
import { chargeMatchFeeTx, creditWalletTx } from './match-fees';
import { REFUND_WINDOW_HOURS } from '../../common/constants';
import { riyadhDateKey, riyadhTimeNow } from '../../common/utils/riyadh';

// Slice 2/4 money primitives live in ./match-fees (shared with the waitlist
// promotion fee path). Re-exported for backwards compatibility with specs.
export { chargeMatchFeeTx } from './match-fees';
import { AppGateway } from '../gateway/app.gateway';
import { RealtimeService } from '../gateway/realtime.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ActivitiesService } from '../activities/activities.service';
import { MailerService } from '../mailer/mailer.service';
import { UpdateMatchScheduleDto } from './dto/update-match-schedule.dto';
import {
  MatchWaitlistService,
  WaitlistPromotion,
  WaitlistEviction,
} from './waitlist.service';

/**
 * Capacity standardisation (owner directive 2026-09-06): match capacity is
 * DERIVED from the pitch format — `max_players = 2 × per-side(pitches.size)`
 * (5v5→10 · 7v7→14 · 8v8→16 · 11v11→22). The client never sets capacity, the
 * same way it never sets pitch cost. Mirrored by the DB trigger
 * `trg_match_capacity` (migration 0034) — this helper is the shared parser.
 */
export function capacityForPitchSize(size: string): number {
  const perSide = parseInt(size.split('v')[0] ?? '', 10);
  if (Number.isNaN(perSide) || perSide <= 0) {
    throw new BadRequestException(`Unknown pitch format "${size}".`);
  }
  return perSide * 2;
}

/**
 * Format a Date in Asia/Riyadh wall-clock for email details boxes.
 * Server-local-safe (the server runs UTC; en-GB gives 24h clock).
 */
export function riyadhLocal(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

/** Margin added on top of the raw pitch cost per player (SAR). */
// P2-441 (run #255): exported so the public-settings endpoint exposes the
// SAME default the pricing path uses (single source of truth; value-only
// import — no DI or module cycle).
export const PLATFORM_MARGIN_SAR = 5;

/** Round a SAR amount up to 2 decimal places (money-safe, never rounds down). */
const round2 = (n: number): number => Math.ceil(n * 100) / 100;

/** D-20261113-10 karma penalty per no-show mark (reversed on un-mark). */
export const NO_SHOW_KARMA_PENALTY = 5;

/** D-20261115-04 late-cancel window: 12h before scheduled kick-off. */
export const LATE_CANCEL_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * Run #225 (D-20261115-04): is a host cancel "late" — i.e. the pitch cost is
 * forfeit to the venue? True when the cancel is NOT at least 12h before
 * kick-off: anything inside the final 12h, AND anything at/after the
 * scheduled start (a match that never got started stays cancellable, and
 * cancelling it after kick-off must not refund the venue's slot). Tier-C
 * review fix: the old `now < start` form let a host dodge the forfeit by
 * waiting until one minute after kick-off. The emergency exemption is
 * separate — the CALLER refunds InProgress matches regardless of this flag
 * (a mid-game emergency cancel is not a late cancel).
 * A missing/unparseable scheduled_at is never late (fail toward the refund).
 */
export function isLateHostCancel(
  scheduledAt: Date | string | null | undefined,
  nowMs: number,
): boolean {
  if (!scheduledAt) return false;
  const startMs = (scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt)).getTime();
  if (Number.isNaN(startMs)) return false;
  return startMs - nowMs < LATE_CANCEL_WINDOW_MS;
}

export interface NearbyMatchRow {
  id: string;
  title: string;
  match_type: string;
  gender_rule: string;
  status: string;
  scheduled_at: Date;
  duration_mins: number;
  price_per_player: number;
  max_players: number;
  spots_filled: number;
  /** P1-17: players queued on a full match (CTA counter). */
  waitlist_count: number;
  /** P2-312: the viewer's waitlist position (null = not queued / anonymous). */
  your_waitlist_position: number | null;
  distance_m: number;
  host_id: string;
  host_name: string | null;
  host_avatar: string | null;
  pitch_id: string;
  pitch_name: string;
  pitch_size?: string;
  pitch_surface?: string;
  venue_name: string;
  venue_city: string;
  is_joined: boolean;
  has_voted: boolean;
  visibility: 'public' | 'private';
  /** Authoritative POTM voting deadline: effective completion + 24h. */
  voting_closes_at?: Date | null;
}

type DB = PostgresJsDatabase<typeof schema>;
/** Tx handle carried into module-level tx helpers (shares the caller's transaction). */
type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];

@Injectable()
export class MatchesService {
  private readonly logger = new Logger(MatchesService.name);

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly walletService: WalletService,
    private readonly appGateway: AppGateway,
    private readonly notificationsService: NotificationsService,
    private readonly activitiesService: ActivitiesService,
    private readonly settings: PlatformSettingsService,
    private readonly realtime: RealtimeService,
    private readonly waitlist: MatchWaitlistService,
    // P1-41 (run #35): optional injection — the mailer self-disables when
    // MailerModule isn't wired into MatchesModule's imports (tests).
    @Optional() private readonly mailer?: MailerService,
  ) {}

  /**
   * Underfill protection: minimum total players (host included) for a match
   * format. Product rule — always even, two fewer than the format capacity:
   * 5v5 (10) → 8, 7v7 (14) → 12, 11v11 (22) → 20. Floored at 2 so tiny
   * formats still have a meaningful minimum.
   */
  static minPlayersFor(maxPlayers: number): number {
    const even = Math.floor((maxPlayers - 2) / 2) * 2;
    return Math.max(2, even);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Match Lifecycle — Auto-complete past matches
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Returns the effective status of a match, auto-completing past matches
   * whose scheduled end time has passed without needing a DB write.
   *
   * Terminal states (Completed, Cancelled) are returned as-is.
   * Active states (Open, Full, InProgress) are promoted to Completed when
   * ``scheduled_at + duration_mins`` is in the past — EXCEPT matches that
   * never reached their `min_players` while still Open/Full (underfill rule,
   * 2026-09-10 KSU incident): a match below its minimum can never have been
   * played, so it reads as `Cancelled` at query time even before the
   * scheduler persists the flip — mirroring `autoCompletePastMatches`.
   * InProgress is exempt: a started match may legitimately dip below the
   * minimum through mid-game withdrawals and still completes.
   */
  private static resolveEffectiveStatus(match: {
    status: string;
    scheduled_at: Date;
    duration_mins: number;
    completed_at: Date | null;
    /** Underfill rule engages only when > 0 (legacy rows exempt). */
    min_players?: number;
    /** Roster total incl. host; unknown → rule cannot engage (safe default). */
    total_players?: number;
  }): string {
    if (['Completed', 'Cancelled'].includes(match.status)) {
      return match.status;
    }
    const endTime = new Date(
      match.scheduled_at.getTime() + match.duration_mins * 60 * 1000,
    );
    if (new Date() >= endTime) {
      const underfilled =
        (match.min_players ?? 0) > 0 &&
        match.status !== 'InProgress' &&
        (match.total_players ?? Number.MAX_SAFE_INTEGER) <
          (match.min_players as number);
      if (underfilled) {
        return 'Cancelled';
      }
      return 'Completed';
    }
    return match.status;
  }

  /**
   * The timestamp POTM voting opens from. Persisted `completed_at` when set,
   * otherwise the scheduled end time — matches that end *between* restarts
   * still carry `completed_at = NULL` (auto-complete runs only at module
   * init), so we must fall back to the scheduled end for the voting window
   * to be correct. This keeps pre-restart (virtual) and post-restart
   * (auto-completed) behaviour identical.
   */
  private static effectiveCompletedAt(match: {
    scheduled_at: Date;
    duration_mins: number;
    completed_at: Date | null;
  }): Date {
    if (match.completed_at) return match.completed_at;
    return new Date(
      match.scheduled_at.getTime() + match.duration_mins * 60 * 1000,
    );
  }

  /**
   * Bulk-update past Open/Full/InProgress matches to Completed.
   * Runs once at module init so the DB state reflects reality.
   * Query-time ``resolveEffectiveStatus`` handles the window between
   * match end and the next restart.
   *
   * Underfill net (2026-09-10 KSU incident): BEFORE the bulk complete, every
   * past-kickoff match still Open/Full below its `min_players` is cancelled
   * through the SAME atomic refund+notify path as the proactive
   * `checkMinPlayers` band — a match that never reached its minimum can never
   * be recorded as played, even if the whole band fell into a downtime window
   * (Render FREE spin-down). The bulk UPDATE additionally carries the
   * NOT-underfilled guard as a second belt against the net↔complete race.
   * Legacy rows (`min_players = 0`) are exempt everywhere.
   *
   * @returns completed rows updated + matches cancelled by the net.
   */
  async autoCompletePastMatches(): Promise<{ completed: number; cancelled: number }> {
    // ── Underfill pass FIRST (2026-09-10 KSU incident): a match whose kickoff
    // has passed while still Open/Full and below `min_players` can never have
    // been played — it must be CANCELLED (refund + notify, exactly like the
    // 60-min band in `checkMinPlayers` Pass 2), never auto-completed. This
    // pass is the safety net for downtime windows: Render FREE spins down
    // when idle, so the `check-min-players` cron can miss the entire
    // 60-minute band overnight; without it, the morning wake-up flipped a
    // 1/14-player match to "Completed" (hit in prod 3× — KSU 7v7 + two
    // Sep-6 matches). Cancelled rows are excluded from the bulk complete
    // below both by their status and by the explicit NOT-UNDERFILLED guard.
    const cancelledByNet = await this.autoCancelUnderfilledPastMatches();

    const result = await this.db.execute(sql`
      UPDATE ${matches}
      SET status = 'Completed',
          completed_at = CASE WHEN status = 'InProgress'
            THEN NOW()
            ELSE scheduled_at + (COALESCE(${matches.duration_mins}, 60) || ' minutes')::interval END,
          updated_at = NOW()
      WHERE status IN ('Open', 'Full', 'InProgress')
        AND scheduled_at + (COALESCE(${matches.duration_mins}, 60) || ' minutes')::interval < NOW()
        AND NOT (
          status IN ('Open', 'Full')
          AND min_players > 0
          AND (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = ${matches.id})
                < min_players
        )
      RETURNING id, pitch_id, is_player_hosted
    `);
    const res = result as unknown as { count?: number; length?: number };
    const flipped = res.count ?? res.length ?? 0;
    // P2-254 (run #237): the RETURNING rows are exactly the newly-completed
    // matches — the review-prompt fan-out runs on these only (never on rows
    // completed by an earlier tick). Defensive: partial mocks may return a
    // bare { count } with no rows.
    const newlyCompleted = (Array.isArray(result) ? (result as unknown[]) : []) as Array<{
      id: string;
      pitch_id: string | null;
      is_player_hosted: boolean | null;
    }>;
    // Slice 3 (player-host-responsibility): flip only changes status — release
    // each flipped player-hosted match's held payout (exactly-once per match;
    // state guard + per-match ledger key make re-runs no-ops). Failures are
    // logged and skipped so one bad match cannot block the scheduler.
    const flippedRows = await this.db
      .select({
        id: matches.id,
        host_id: matches.host_id,
        price_per_player: matches.price_per_player,
      })
      .from(matches)
      .where(and(eq(matches.status, 'Completed'), eq(matches.host_payout_state, 'held')));

    // P2-252-1 (run #161 Reviewer A MINOR): the margin is the same value on
    // every iteration — read it ONCE above the loop instead of per match.
    // Best-effort with the constant fallback: a settings outage must not
    // break the auto-complete scheduler tick (the old per-match try/catch
    // absorbed this failure; the hoisted read preserves that resilience).
    let margin = PLATFORM_MARGIN_SAR;
    try {
      margin = await this.settings.getNumber('platform_margin_sar', PLATFORM_MARGIN_SAR);
    } catch (err) {
      this.logger.warn(
        `platform_margin_sar read failed; using default ${PLATFORM_MARGIN_SAR}: ${(err as Error).message}`,
      );
    }

    for (const m of flippedRows) {
      try {
        const out = await this.db.transaction(async (tx) =>
          releaseHostPayoutInTx(
            tx,
            {
              matchesTable: matches,
              matchPlayersTable: match_players,
              usersTable: users,
              transactionsTable: transactions,
            },
            m,
            margin,
          ),
        );
        if (out.paid) {
          this.logger.log(
            `host_payout_released(auto) match=${m.id} host=${m.host_id} amount_sar=${out.amountSar}`,
          );
          // P2-193 (run #155): same voice as the manual release — the auto
          // loop fires while nobody is watching, which is exactly when the
          // host needs the "your payout landed" signal. Best-effort.
          try {
            const [titleRow] = await this.db
              .select({ title: matches.title })
              .from(matches)
              .where(eq(matches.id, m.id))
              .limit(1);
            await this.notificationsService.sendPushToUsers([m.host_id], {
              key: 'payout_released',
              // Pass title through UNDEFINED when missing — the catalog's
              // per-locale fallback ('your match' / 'مباراتك') must win over a
              // hardcoded English default (PR-Agent r1 focus area, run #155).
              vars: { title: titleRow?.title, amount: out.amountSar },
              data: { type: 'payout-released', matchId: m.id },
            });
          } catch (err) {
            this.logger.error(`payout_released push failed for ${m.id}: ${(err as Error).message}`);
          }
        }
      } catch (err) {
        this.logger.error(
          `auto payout release failed for ${m.id}: ${(err as Error).message}`,
        );
      }
    }

    // ── Stranded-row sweep AFTER the net (2026-09-11 Al-Nakheel incident):
    // rows the OLD code wrongly completed while the new code was not yet
    // live (deploy gap / downtime spanning a cutover) are terminal and
    // therefore invisible to every other enforcement path — heal them on
    // every tick. Zero-cost no-op when there are no stranded rows; the
    // bulk-complete equality signature keeps genuinely-played rows safe.
    const healedStranded = await this.healStrandedCompletedMatches();

    // P2-254 (run #237): invite each newly-completed paid venue match's roster
    // to rate the venue. Failure-isolated per match — the helper never throws,
    // so the fan-out is safely concurrent (PR-Agent r1 MINOR: serial awaits
    // would delay the scheduler tick N round-trips after a bulk completion).
    await Promise.all(
      newlyCompleted.map((row) =>
        this.fireVenueReviewPrompt(row.id, row.pitch_id, row.is_player_hosted === true),
      ),
    );

    // Underfill net + bulk complete are both done — report all counters
    // (the scheduler logs; tests assert ordering net-before-complete).
    return { completed: flipped, cancelled: cancelledByNet + healedStranded };
  }

  /**
   * P1-1 scheduler: finalize POTM voting for every Completed match whose
   * 24h voting window has closed and whose winner was never announced.
   *
   * Idempotent: guarded by `pom_winner_id IS NULL AND pom_announced_at IS NULL`,
   * and `announcePomWinner` itself no-ops once announced.
   * Tie at the top (or zero votes): NO winner is announced — voting is closed
   * by stamping `pom_announced_at` so the match drops out of the per-tick
   * scan (votes cannot change after the window closes).
   *
   * @returns number of matches finalized this tick.
   */
  async finalizePomVoting(): Promise<number> {
    const due = await this.db
      .select({
        id: matches.id,
        status: matches.status,
        scheduled_at: matches.scheduled_at,
        duration_mins: matches.duration_mins,
        completed_at: matches.completed_at,
        pom_winner_id: matches.pom_winner_id,
        pom_announced_at: matches.pom_announced_at,
      })
      .from(matches)
      .where(
        and(
          isNull(matches.pom_winner_id),
          isNull(matches.pom_announced_at),
          sql`${matches.scheduled_at} + (COALESCE(${matches.duration_mins}, 60) * INTERVAL '1 minute') + (${MatchesService.VOTING_WINDOW_HOURS} * INTERVAL '1 hour') < NOW()`,
        ),
      )
      .limit(50);

    let finalized = 0;
    for (const match of due) {
      try {
        const winner = await this.tallyPomVotes(match.id);
        if (winner.length > 0) {
          const topCount = winner[0].vote_count;
          const tied = winner.filter((r) => r.vote_count === topCount);
          if (tied.length === 1) {
            await this.announcePomWinner(match.id, null, null, {
              id: winner[0].candidate_id,
              fullName: winner[0].full_name ?? 'Player',
              avatarUrl: winner[0].avatar_url,
              voteCount: winner[0].vote_count,
            });
            finalized += 1;
            continue;
          }
        }
        // No votes, or a tie at the top: voting is closed with nothing to
        // announce. Stamp pom_announced_at so this match drops out of the
        // per-tick scan (votes cannot change after the window closes).
        await this.db
          .update(matches)
          .set(withTimestamp({ pom_announced_at: new Date() }))
          .where(eq(matches.id, match.id));
      } catch (err) {
        this.logger.error(
          `POTM finalize failed for match ${match.id}: ${(err as Error).message}`,
        );
      }
    }
    if (finalized > 0) {
      this.logger.log(`POTM scheduler: finalized ${finalized} match(es).`);
    }
    return finalized;
  }

  /**
   * P1-1 scheduler + P2-100 (run #74): "match starting soon" reminder LADDER
   * pushed to confirmed players of upcoming matches:
   * - T-24h leg: day-ahead touch, window [24h−15m, 24h+15m) before kickoff —
   *   effective accuracy ±15m at the 15-min tick cadence (documented).
   * - T-45m leg: window [15m, 45m) before kickoff (unchanged).
   * Each match is reminded AT MOST ONCE per leg (reminders_sent_at /
   * reminders_24h_sent_at stamp guards). A late joiner now always gets the
   * T-45m reminder regardless of which side of the old single window they
   * joined in, plus the day-ahead anchor.
   *
   * @returns per-leg match counts for the scheduler log.
   */
  async sendMatchStartReminders(): Promise<{ sent45: number; sent24: number }> {
    // P2-100: ladder legs. The interval strings are compile-time constants
    // (no user input — sql.raw is safe here) so the SQL text stays in the
    // same readable form as the original single-window implementation.
    const LEGS = [
      {
        name: 'T-24h',
        dayAhead: true,
        pushKey: 'match_starting_24h',
        mailTemplate: 'match_reminder_24h',
        lower: "INTERVAL '23 hours 45 minutes'",
        upper: "INTERVAL '24 hours 15 minutes'",
      },
      {
        name: 'T-45m',
        dayAhead: false,
        pushKey: 'match_starting_soon',
        mailTemplate: 'match_reminder',
        lower: "INTERVAL '15 minutes'",
        upper: "INTERVAL '45 minutes'",
      },
    ] as const;

    let sent45 = 0;
    let sent24 = 0;
    for (const leg of LEGS) {
      const soon = await this.db
        .select({
          id: matches.id,
          title: matches.title,
          scheduled_at: matches.scheduled_at,
        })
        .from(matches)
        .where(
          and(
            // Stamp-once per leg: NULL = this leg has not fired yet.
            isNull(
              leg.dayAhead ? matches.reminders_24h_sent_at : matches.reminders_sent_at,
            ),
            inArray(matches.status, ['Open', 'Full']),
            sql`${matches.scheduled_at} > NOW() + ${sql.raw(leg.lower)}`,
            sql`${matches.scheduled_at} <= NOW() + ${sql.raw(leg.upper)}`,
          ),
        )
        .limit(50);

      for (const match of soon) {
        try {
          const players = await this.db
            .select({ user_id: match_players.user_id })
            .from(match_players)
            .where(
              and(
                eq(match_players.match_id, match.id),
                eq(match_players.no_show, false),
              ),
            );

          if (players.length > 0) {
            const kickoff = new Date(match.scheduled_at);
            await this.notificationsService.sendPushToUsers(
              players.map((p) => p.user_id),
              {
                key: leg.pushKey, // P2-8: text localized per subscriber
                vars:
                  leg.dayAhead
                    ? {
                        title: match.title,
                        kickoffISO: kickoff.toISOString(),
                        // Day-ahead copy leads with the Riyadh-local DATE.
                        kickoffDateISO: kickoff.toISOString(),
                      }
                    : { title: match.title, kickoffISO: kickoff.toISOString() },
                // Distinct type per leg → distinct notification tag
                // (type:matchId), so the 24h and 45m pushes never
                // renotify-replace each other (run-#70 collision class).
                data: { type: leg.pushKey, matchId: match.id },
              },
            );
            // P1-41 (run #35): email mirror of the reminder (E2). Best-effort
            // — the mailer never throws; recipients w/o verified email are
            // skipped inside. Riyadh-local kickoff string for the details box.
            if (this.mailer) {
              this.mailer
                .sendToUsers(
                  players.map((p) => p.user_id),
                  leg.mailTemplate,
                  { title: match.title },
                  {
                    matchId: match.id,
                    matchTitle: match.title,
                    when: riyadhLocal(kickoff),
                  },
                )
                // P2-169 (run #115): logged + Sentry'd, not swallowed.
                .catch((err: unknown) =>
                  reportFanOutError('matches.reminder-email', err),
                );
            }
          }

          await this.db
            .update(matches)
            .set(
              withTimestamp(
                leg.dayAhead
                  ? { reminders_24h_sent_at: new Date() }
                  : { reminders_sent_at: new Date() },
              ),
            )
            .where(eq(matches.id, match.id));
          if (leg.dayAhead) sent24 += 1;
          else sent45 += 1;
        } catch (err) {
          this.logger.error(
            `Reminder (${leg.name}) failed for match ${match.id}: ${(err as Error).message}`,
          );
        }
      }
    }
    if (sent45 + sent24 > 0) {
      this.logger.log(
        `Reminder scheduler: reminded ${sent45} T-45m + ${sent24} T-24h match(es).`,
      );
    }
    return { sent45, sent24 };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Underfill protection — match-day nudges + auto-cancel below minimum
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Scheduler-driven underfill protection. Two passes per tick:
   *
   * 1. HOST NUDGE — on match day (Asia/Riyadh), while the roster total is
   *    below `min_players`, remind the host to invite players (bell + push),
   *    at most once per hour (`last_nudge_at`). Reaching minimum clears the
   *    timestamp, so a later drop (withdrawal) nudges again immediately from
   *    `leaveMatch` and hourly nudging resumes.
   * 2. AUTO-CANCEL — a match still below minimum when kick-off is within the
   *    next hour is cancelled automatically (status → Cancelled, koralink slot
   *    released, host refunded exactly `pitch_cost_sar`) and every roster
   *    player is notified. Guarded UPDATE makes it single-shot even if ticks
   *    overlap.
   *
   * Legacy rows (`min_players = 0`) are exempt from both passes.
   */
  async checkMinPlayers(): Promise<{ nudged: number; cancelled: number }> {
    let nudged = 0;
    let cancelled = 0;

    // ── Pass 0: re-arm nudges for matches that reached minimum. ──
    await this.db.execute(sql`
      UPDATE ${matches}
      SET last_nudge_at = NULL, updated_at = NOW()
      WHERE min_players > 0
        AND last_nudge_at IS NOT NULL
        AND status IN ('Open', 'Full')
        AND (
          SELECT COUNT(*)::int FROM ${match_players} mp
          WHERE mp.match_id = ${matches.id}
        ) >= ${matches.min_players}
    `);

    // ── Pass 1: hourly host nudges on match day (below minimum). ──
    const due = await this.db.execute(sql`
      SELECT m.id, m.title, m.host_id, m.min_players,
             m.scheduled_at, m.last_nudge_at,
             (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
               AS total_players
      FROM matches m
      WHERE m.status IN ('Open', 'Full')
        AND m.min_players > 0
        AND (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')::date
              = (NOW() AT TIME ZONE 'Asia/Riyadh')::date
        AND m.scheduled_at > NOW() + INTERVAL '61 minutes'
        AND (m.last_nudge_at IS NULL
             OR m.last_nudge_at < NOW() - INTERVAL '1 hour')
        AND (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
              < m.min_players
      ORDER BY m.scheduled_at ASC
      LIMIT 50
    `);

    for (const row of (due as unknown as Array<{
      id: string; title: string; host_id: string; min_players: number;
      total_players: number;
    }>)) {
      try {
        const needed = row.min_players - row.total_players;
        await this.activitiesService.record({
          actorId: row.host_id,
          verb: 'host_underfilled_nudge',
          matchId: row.id,
          recipients: [row.host_id],
          excludeActor: false,
        });
        await this.notificationsService.sendPushToUsers([row.host_id], {
          key: 'players_needed', // P2-8: text localized per subscriber
          vars: { title: row.title, needed },
          // Run #70: own semantic type — was 'match-chat' (tag collision with
          // real chat pushes for the same match, renotify-replaced them).
          data: { type: 'players_needed', matchId: row.id },
        });
        await this.db.execute(sql`
          UPDATE ${matches} SET last_nudge_at = NOW(), updated_at = NOW()
          WHERE id = ${row.id}::text
        `);
        nudged += 1;
      } catch (err) {
        this.logger.error(
          `Underfill nudge failed for match ${row.id}: ${(err as Error).message}`,
        );
      }
    }

    // ── Pass 2: auto-cancel matches below minimum within the hour. ──
    const expiring = await this.db.execute(sql`
      SELECT m.id, m.title, m.host_id, m.booking_mode, m.booking_slot_id,
             m.pitch_cost_sar, m.min_players, m.is_player_hosted,
             m.host_payout_state,
             (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
               AS total_players
      FROM matches m
      WHERE m.status IN ('Open', 'Full')
        AND m.min_players > 0
        AND m.scheduled_at > NOW()
        AND m.scheduled_at <= NOW() + INTERVAL '60 minutes'
        AND (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
              < m.min_players
      ORDER BY m.scheduled_at ASC
      LIMIT 50
    `);

    for (const row of (expiring as unknown as Array<{
      id: string; title: string; host_id: string; booking_mode: string;
      booking_slot_id: string | null; pitch_cost_sar: string | null;
      min_players: number; is_player_hosted: boolean | null; total_players: number;
      host_payout_state: string | null;
    }>)) {
      try {
        if (await this.autoCancelExpiringRow(row)) {
          cancelled += 1;
        }
      } catch (err) {
        this.logger.error(
          `Auto-cancel failed for match ${row.id}: ${(err as Error).message}`,
        );
      }
    }

    if (nudged > 0 || cancelled > 0) {
      this.logger.log(
        `Underfill scheduler: nudged ${nudged} host(s), auto-cancelled ${cancelled} match(es).`,
      );
    }
    return { nudged, cancelled };
  }

  /**
   * Single-shot atomic auto-cancel of ONE underfilled match row (P0-4).
   *
   * Shared by both underfill enforcement paths:
   * - `checkMinPlayers` Pass 2 (the every-10-minutes "check-min-players"
   *   cron — the proactive band, kickoff within 60 minutes), and
   * - `autoCancelUnderfilledPastMatches` (the reactive net inside
   *   `autoCompletePastMatches` — past-kickoff matches the cron missed, e.g.
   *   the whole band fell into a Render FREE spin-down window).
   *
   * Guard + refund + ledger + slot release commit together or not at all
   * (before run #13 the guard committed FIRST and a later failure left a
   * cancelled match with a booked slot and an unrefunded host — silent money
   * loss, no retry possible once status left Open/Full). Mirrors manual
   * cancelMatch (in-tx release + refund from pitch_cost_sar,
   * `refund-<id>` idempotency key). Post-commit: roster + waiters notified
   * (bell + push, verb `match_auto_cancelled`), queue cleared.
   */
  private async autoCancelExpiringRow(
    row: {
      id: string; title: string; host_id: string; booking_mode: string;
      booking_slot_id: string | null; pitch_cost_sar: string | null;
      min_players: number; is_player_hosted: boolean | null; total_players: number;
      host_payout_state: string | null;
    },
    fromStatuses: string[] = ['Open', 'Full'],
  ): Promise<boolean> {
    let guardWon = false;
    let releasedSlot = false;
    let refundedSar = 0;
    // P2-193 (run #155): refunded payers for the post-commit refund pushes.
    // P2-262 (run #229): const — collected via push, never reassigned (lint).
    const refundRecipients: Array<{ userId: string; amountSar: string }> = [];
    await this.db.transaction(async (tx) => {
      // Statuses are code-controlled enum literals (never user input), so
      // inlining them as SQL literals is safe. The heal path cancels FROM
      // 'Completed' (stranded rows); the live nets cancel from Open/Full.
      const statusList = sql.join(
        fromStatuses.map((s) => sql`${s}`),
        sql`, `,
      );
      const guard = await tx.execute(sql`
        UPDATE ${matches}
        SET status = 'Cancelled', completed_at = NULL, updated_at = NOW()
        WHERE id = ${row.id}::text AND status IN (${statusList})
      `);
      // Driver-shape-tolerant affected-rows check (2026-09-11 Al-Nakheel E2E):
      // drizzle over postgres-js returns a RowList carrying `.count` — the
      // previous `.rowCount` read was a jest-mock shape, undefined in prod,
      // so the guard "won" even at 0 affected rows and the post-guard money/
      // notify steps ran on a row the guard never flipped. jest mocks return
      // { rowCount }; production returns { count }; accept either.
      const affected =
        (guard as unknown as { rowCount?: number; count?: number }).rowCount ??
        (guard as unknown as { count?: number }).count ??
        0;
      if (affected === 0) return;
      guardWon = true;

      // Slice 4 (player-host-responsibility): refund EVERY current-roster
      // payer 100% — auto-cancel is never the player's fault. Per-episode
      // keys; fee snapshots are cleared so a later delete can't double-
      // count them (the rows themselves are preserved as the attendance/
      // audit record; forfeited fees were never snapshotted).
      const payers = await tx
        .select({
          id: schema.match_players.id,
          user_id: schema.match_players.user_id,
          fee_paid_sar: schema.match_players.fee_paid_sar,
        })
        .from(schema.match_players)
        .where(
          and(
            eq(schema.match_players.match_id, row.id),
            sql`${schema.match_players.fee_paid_sar} IS NOT NULL`,
          ),
        );
      for (const p of payers) {
        const amt = p.fee_paid_sar ? parseFloat(p.fee_paid_sar) : 0;
        if (amt > 0) {
          await creditWalletTx(
            tx,
            p.user_id,
            amt,
            `refund-join-${p.id}`,
            'REFUND',
            row.id,
          );
          refundRecipients.push({ userId: p.user_id, amountSar: amt.toFixed(2) });
        }
      }
      if (payers.length > 0) {
        await tx
          .update(schema.match_players)
          .set({ fee_paid_sar: null })
          .where(
            and(
              eq(schema.match_players.match_id, row.id),
              sql`${schema.match_players.fee_paid_sar} IS NOT NULL`,
            ),
          );
      }

      // Slice 3: a cancelled player-hosted match must never pay out —
      // guarded flip held → cancelled (idempotent; no-op when not held,
      // skipped entirely for venue-owned legacy rows). The guarded UPDATE is
      // issued for EVERY player-hosted row (PR-Agent r2 run-#229: our SELECT
      // snapshot can be STALE — a hold created between the sweep SELECT and
      // this tx must still be caught by the WHERE clause, so the pre-check
      // may NOT gate the statement). The lost-race alert, however, fires
      // only when the snapshot said 'held' AND 0 rows affected — a true
      // concurrent-release race, not a benign never-held no-op.
      if (row.is_player_hosted) {
        const flip = await tx
          .update(matches)
          .set(withTimestamp({ host_payout_state: 'cancelled' }))
          .where(
            and(
              eq(matches.id, row.id),
              eq(matches.host_payout_state, 'held'),
            ),
          );
        const affected =
          (flip as unknown as { rowCount?: number; count?: number }).rowCount ??
          (flip as unknown as { count?: number }).count ??
          1;
        if (affected === 0 && row.host_payout_state === 'held') {
          // Money anomaly, not routine noise: the hold we came to cancel was
          // already gone (concurrent release), i.e. the host may have been
          // paid while this match still cancels. Alert-grade (Claude tier-B
          // run-#229): error-level Pino + Sentry so it surfaces.
          this.logger.error(
            `host_payout_hold_lost_race match=${row.id} — hold already flipped by a concurrent release; auto-cancel proceeds, payout stayed with the winner.`,
          );
          Sentry.captureException(
            new Error(
              `host_payout_hold_lost_race: concurrent release won the payout hold on match ${row.id} during auto-cancel`,
            ),
            { tags: { scope: 'api-money', event: 'host_payout_hold_lost_race' } },
          );
        }
      }

      // Release a koralink slot + refund the host exactly what he was
      // debited (same semantics as manual cancelMatch). P2-244 (run #158):
      // the hand-rolled INSERT + unguarded balance UPDATE moved onto
      // creditWalletTx — the replay pre-check, user-existence guard and
      // 23505→409 mapping now protect this automated refund exactly like
      // every other credit path (joiner refunds above, forfeits, payouts).
      if (row.booking_mode === 'koralink' && row.booking_slot_id) {
        const refundSar = moneyToNumber(row.pitch_cost_sar);
        if (refundSar > 0) {
          await creditWalletTx(
            tx,
            row.host_id,
            refundSar,
            `refund-${row.id}`,
            'REFUND',
            row.id,
          );
          refundedSar = refundSar;
        }
        await tx
          .update(pitch_slots)
          .set(withTimestamp({ is_booked: false, booked_match_id: null }))
          .where(eq(pitch_slots.id, row.booking_slot_id));
        releasedSlot = true;
      }
    });
    if (!guardWon) {
      // Guard lost the race — the match was cancelled concurrently.
      return false;
    }

    // Notify every roster player (host included) — bell + push.
    // Post-commit fan-out is best-effort (run #157): a push-provider or
    // activity-write throw here previously propagated out of the scheduler
    // tick AFTER the cancel + refunds had fully committed — the money side
    // is durable, so the notification failure must not surface as an error.
    try {
      const players = await this.db
        .select({ user_id: match_players.user_id })
        .from(match_players)
        .where(eq(match_players.match_id, row.id));
      const rosterIds = players.map((p) => p.user_id);
      if (rosterIds.length > 0) {
        await this.activitiesService.record({
          actorId: row.host_id,
          verb: 'match_auto_cancelled',
          matchId: row.id,
          recipients: rosterIds,
          excludeActor: false,
        });
        await this.notificationsService.sendPushToUsers(rosterIds, {
          key: 'match_cancelled', // P2-8: text localized per subscriber
          vars: { title: row.title },
          data: { type: 'match-cancelled', matchId: row.id },
        });
      }
    } catch (err) {
      this.logger.error(
        `auto-cancel roster notification failed for ${row.id}: ${(err as Error).message}`,
      );
    }

    // P1-17: the queue dies with the match — clear it and tell the waiters.
    // Same best-effort rule (run #157): the cancel is already committed.
    try {
      const queuedPlayers = await this.db
        .select({ user_id: match_waitlist.user_id })
        .from(match_waitlist)
        .where(eq(match_waitlist.match_id, row.id));
      if (queuedPlayers.length > 0) {
        await this.db
          .delete(match_waitlist)
          .where(eq(match_waitlist.match_id, row.id));
        await this.notificationsService.sendPushToUsers(
          queuedPlayers.map((q) => q.user_id),
          {
            key: 'waitlist_closed', // P2-8: text localized per subscriber
            vars: { title: row.title },
            data: { type: 'match-cancelled', matchId: row.id },
          },
        );
      }
    } catch (err) {
      this.logger.error(
        `auto-cancel waitlist clear/notify failed for ${row.id}: ${(err as Error).message}`,
      );
    }
    this.logger.log(
      `Auto-cancelled underfilled match ${row.id} (${row.total_players}/${row.min_players} players, refunded=${refundedSar} SAR, slotReleased=${releasedSlot}).`,
    );

    // P2-193 (run #155): refund pushes for auto-cancelled matches — an
    // overnight auto-cancel previously left unexplained wallet credits.
    for (const r of refundRecipients) {
      try {
        await this.notificationsService.sendPushToUsers([r.userId], {
          key: 'refund_credited',
          vars: { title: row.title, amount: r.amountSar },
          data: { type: 'refund-credited', matchId: row.id },
        });
      } catch (err) {
        this.logger.error(`refund_credited push failed for ${row.id}/${r.userId}: ${(err as Error).message}`);
      }
    }
    if (refundedSar > 0) {
      try {
        await this.notificationsService.sendPushToUsers([row.host_id], {
          key: 'refund_credited',
          vars: { title: row.title, amount: refundedSar.toFixed(2) },
          data: { type: 'refund-credited', matchId: row.id },
        });
      } catch (err) {
        this.logger.error(`refund_credited (pitch) push failed for ${row.id}: ${(err as Error).message}`);
      }
    }
    return true;
  }

  /**
   * Reactive underfill net (2026-09-10 KSU incident): cancel past-kickoff
   * matches that are STILL Open/Full below `min_players` — the ones the
   * proactive `checkMinPlayers` band missed during a downtime window. Runs
   * inside `autoCompletePastMatches` BEFORE the bulk complete, on every tick
   * AND at module init, so a match can never be recorded as "played" when it
   * never had the minimum. Same SELECT shape as the Pass-2 band minus the
   * time window; `autoCancelExpiringRow` re-checks status atomically, so a
   * row already cancelled by the concurrent cron is a no-op.
   *
   * @returns number of matches cancelled this pass.
   */
  async autoCancelUnderfilledPastMatches(): Promise<number> {
    const overdue = await this.db.execute(sql`
      SELECT m.id, m.title, m.host_id, m.booking_mode, m.booking_slot_id,
             m.pitch_cost_sar, m.min_players, m.is_player_hosted,
             m.host_payout_state,
             (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
               AS total_players
      FROM matches m
      WHERE m.status IN ('Open', 'Full')
        AND m.min_players > 0
        AND m.scheduled_at + (COALESCE(m.duration_mins, 60) || ' minutes')::interval
              <= NOW()
        AND (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
              < m.min_players
      ORDER BY m.scheduled_at ASC
      LIMIT 50
    `);

    let cancelled = 0;
    for (const row of (overdue as unknown as Array<{
      id: string; title: string; host_id: string; booking_mode: string;
      booking_slot_id: string | null; pitch_cost_sar: string | null;
      min_players: number; is_player_hosted: boolean | null; total_players: number;
      host_payout_state: string | null;
    }>)) {
      try {
        if (await this.autoCancelExpiringRow(row)) {
          cancelled += 1;
        }
      } catch (err) {
        this.logger.error(
          `Overdue underfill auto-cancel failed for match ${row.id}: ${(err as Error).message}`,
        );
      }
    }
    if (cancelled > 0) {
      this.logger.log(
        `Overdue underfill net: auto-cancelled ${cancelled} past-kickoff match(es) below minimum.`,
      );
    }
    return cancelled;
  }

  /**
   * Self-healing sweep for stranded rows (2026-09-11 Al-Nakheel incident).
   *
   * The underfill net can only cancel rows it can still SEE (status Open or
   * Full). If an entire enforcement window falls into a deploy gap — Render
   * FREE spun down while `main` carried the OLD code (no net), or the net's
   * cron missed the band across a code cutover — the old bulk complete flips
   * a below-minimum match to `Completed` and, because terminal states are
   * never re-examined, it stays wrongly Completed FOREVER. Hit in prod: the
   * Al-Nakheel 11v11 (1/22 roster, min 20) was flipped at 13:20 UTC on Sep 10
   * by pre-PR-#22 code; PR #22 went live 2.5 hours later and could never see
   * the terminal row.
   *
   * The healing predicate is FALSE-POSITIVE-PROOF via the bulk-complete
   * signature: `completed_at = scheduled_at + duration` at microsecond
   * precision is ONLY ever written by the auto-completer onto rows that
   * were Open/Full at flip time (2026-09-11: the bulk UPDATE now stamps
   * NOW() for InProgress rows — their true end — precisely so a match that
   * played with mid-game withdrawals can never carry the signature; on
   * legacy rows completed before this change, a signature match with a
   * below-minimum roster is still impossible-to-confuse, because InProgress
   * matches were EXCLUDED from every underfill cancel by design and the
   * roster of a genuinely-played game was ≥ minimum when the bulk flip
   * stamped it — dips below minimum require leaves, which are blocked on
   * Completed rows by the terminal-state guard shipped in the same change).
   * A host's UI completion stamps `completed_at = NOW()` at an arbitrary
   * click instant, which can never equal the computed scheduled end exactly.
   * The roster predicate re-checks below-minimum from the
   * SELECT, and `autoCancelExpiringRow` re-checks status atomically in its
   * guard, so a concurrently-joined match is never cancelled. Legacy rows
   * (min_players = 0) are exempt, mirroring every other underfill path.
   *
   * Runs every tick right after the net (see autoCompletePastMatches), so a
   * newly stranded row heals on the very next tick after the deploy lands.
   * Money is safe: `autoCancelExpiringRow` refunds every fee payer, flips
   * the player-host payout held → cancelled, and releases the koralink slot.
   *
   * @returns number of stranded matches healed this tick.
   */
  async healStrandedCompletedMatches(): Promise<number> {
    const stranded = await this.db.execute(sql`
      SELECT m.id, m.title, m.host_id, m.booking_mode, m.booking_slot_id,
             m.pitch_cost_sar, m.min_players, m.is_player_hosted,
             m.host_payout_state,
             (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
               AS total_players
      FROM matches m
      WHERE m.status = 'Completed'
        AND m.completed_at IS NOT NULL
        AND m.completed_at
              = m.scheduled_at + (COALESCE(m.duration_mins, 60) || ' minutes')::interval
        AND m.min_players > 0
        AND (SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = m.id)
              < m.min_players
      ORDER BY m.scheduled_at ASC
      LIMIT 50
    `);

    let healed = 0;
    for (const row of (stranded as unknown as Array<{
      id: string; title: string; host_id: string; booking_mode: string;
      booking_slot_id: string | null; pitch_cost_sar: string | null;
      min_players: number; is_player_hosted: boolean | null; total_players: number;
      host_payout_state: string | null;
    }>)) {
      try {
        // Stranded rows are TERMINAL (Completed) — the heal must cancel FROM
        // 'Completed', unlike the live nets whose rows are Open/Full.
        if (await this.autoCancelExpiringRow(row, ['Open', 'Full', 'Completed'])) {
          healed += 1;
        }
      } catch (err) {
        this.logger.error(
          `Stranded-row heal failed for match ${row.id}: ${(err as Error).message}`,
        );
      }
    }
    if (healed > 0) {
      this.logger.log(
        `Stranded-row sweep: healed ${healed} wrongly-completed below-minimum match(es) → Cancelled.`,
      );
    }
    return healed;
  }

  /** Tally POTM votes for one match (POTM invariant: roster member, no no-show). */
  private async tallyPomVotes(matchId: string): Promise<
    Array<{
      candidate_id: string;
      full_name: string | null;
      avatar_url: string | null;
      vote_count: number;
    }>
  > {
    const voteCounts = await this.db.execute(sql`
      SELECT
        mv.candidate_id,
        u.full_name,
        u.avatar_url,
        COUNT(*)::int AS vote_count
      FROM ${match_votes} mv
      INNER JOIN ${users} u ON u.id = mv.candidate_id
      INNER JOIN ${match_players} mp
        ON mp.match_id = mv.match_id
       AND mp.user_id = mv.candidate_id
       AND mp.no_show = false
      WHERE mv.match_id = ${matchId}
      GROUP BY mv.candidate_id, u.full_name, u.avatar_url
      ORDER BY vote_count DESC
      LIMIT 5
    `);
    return voteCounts as unknown as Array<{
      candidate_id: string;
      full_name: string | null;
      avatar_url: string | null;
      vote_count: number;
    }>;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Discovery feed — PostGIS ST_DWithin geo-filter
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Returns matches ordered by proximity when coordinates are supplied
   * (nearest-first, soft geo — never a hard radius exclusion), otherwise
   * chronologically. Private matches are returned only to their own
   * host/participants.
   * optionally filtered by date.
   *
   * Uses Drizzle's `sql` template tag for raw PostGIS function calls so the
   * ORM does not need to understand the `geography` column type.
   *
   * ST_DWithin implementation:
   *   ST_DWithin(m.location, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography, radiusMetres)
   * returns true when the great-circle distance (metres) is within the radius.
   */
  async findNearby(
    dto: GetMatchesDto,
    currentUserId?: string,
  ): Promise<{ matches: NearbyMatchRow[]; total?: number; hasMore: boolean }> {
    const {
      lat,
      lng,
      // radius_km: hard cutoff deliberately descoped (run #12) — the query
      // orders by distance without clipping; destructuring skips it.
      date,
      format,
      gender,
      max_price,
      venue_id,
      neighborhood,
      time,
      limit,
      offset,
    } = dto;

    if ((lat === undefined) !== (lng === undefined)) {
      throw new BadRequestException('Both lat and lng must be provided together.');
    }

    const hasCoords = lat !== undefined && lng !== undefined;

    // ── Date window filter (Riyadh local day, matches the PWA's dateInRiyadh) ──
    const dateClause = date
      ? sql`AND (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')::date = ${date}::date`
      : sql``;

    // ── Time-of-day window filter (Riyadh local hour of scheduled_at; run #12).
    // `night` wraps past midnight ([23→04)) so the OR-form is used there.
    const timeClause = time
      ? TIME_WINDOWS[time].startHour <= TIME_WINDOWS[time].endHour
        ? sql`AND EXTRACT(HOUR FROM (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')) >= ${TIME_WINDOWS[time].startHour}
             AND EXTRACT(HOUR FROM (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')) < ${TIME_WINDOWS[time].endHour}`
        : sql`AND (EXTRACT(HOUR FROM (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')) >= ${TIME_WINDOWS[time].startHour}
             OR EXTRACT(HOUR FROM (m.scheduled_at AT TIME ZONE 'Asia/Riyadh')) < ${TIME_WINDOWS[time].endHour})`
      : sql``;

    // ── Geo: SOFT — distance is computed for sorting/badging only. Discovery
    // never excludes matches by radius: a public match anywhere is visible to
    // everyone (product decision, US2). NULL location → NULL distance. ──
    const distanceExpr = hasCoords
      ? sql`ST_Distance(
            m.location,
            ST_SetSRID(ST_MakePoint(${lng ?? 0}, ${lat ?? 0}), 4326)::geography
          )`
      : sql`NULL`;

    // ── Format filter (5v5, 7v7, 8v8, 11v11) ──────────────────────────────
    const formatClause = format
      ? sql`AND p.size = ${format}`
      : sql``;

    // ── Gender filter — normalize PWA tokens (men|women|mixed) to the DB
    // GenderRule enum ('Men Only' | 'Women Only' | 'Mixed') before matching.
    // The query contract accepts both forms; see GetMatchesDto.GENDER_QUERY_VALUES.
    const genderClause = gender
      ? sql`AND m.gender_rule = ${normalizeGenderRule(gender)}`
      : sql``;

    // ── Max price filter ──────────────────────────────────────────────────
    const priceClause = max_price != null
      ? sql`AND m.price_per_player::float <= ${max_price}`
      : sql``;

    // ── Venue filter (for club detail screen) ────────────────────────────
    const venueClause = venue_id
      ? sql`AND v.id = ${venue_id}::text`
      : sql``;

    // ── Neighborhood filter (search-suggestions feature): ILIKE against the
    // venue's address — the same free-text the suggestions endpoint extracts
    // neighborhoods from. Additive AND, never short-circuits other filters.
    const neighborhoodTerm = neighborhood?.trim();
    const neighborhoodClause = neighborhoodTerm
      ? sql`AND v.address ILIKE ${'%' + escapeLikePattern(neighborhoodTerm) + '%'} ESCAPE '\\'`
      : sql``;

    // db.execute returns rows typed as Record<string,unknown>[] for raw SQL;
    // the SELECT list is fixed, so the cast to NearbyMatchRow[] is safe here.
    const rows = await this.db.execute(sql`
      SELECT
        m.id,
        m.title,
        m.match_type,
        m.gender_rule,
        m.status,
        m.scheduled_at,
        m.duration_mins,
        m.price_per_player::float AS price_per_player,
        m.max_players,
        (SELECT COUNT(*)::int FROM match_players mpx WHERE mpx.match_id = m.id) AS spots_filled,
        (SELECT COUNT(*)::int FROM match_waitlist w WHERE w.match_id = m.id) AS waitlist_count,
        (SELECT w.position::int FROM match_waitlist w WHERE w.match_id = m.id AND w.user_id = ${currentUserId ?? null}::text LIMIT 1) AS your_waitlist_position,
        ${distanceExpr}           AS distance_m,
        u.id                      AS host_id,
        u.full_name               AS host_name,
        u.avatar_url              AS host_avatar,
        p.id                      AS pitch_id,
        p.name                    AS pitch_name,
        p.size                    AS pitch_size,
        p.surface_type            AS pitch_surface,
        v.name                    AS venue_name,
        v.city                    AS venue_city,
        COALESCE(BOOL_OR(mp.user_id = ${currentUserId}::text), FALSE) AS is_joined,
        EXISTS(SELECT 1 FROM match_votes mv WHERE mv.match_id = m.id AND mv.voter_id = ${currentUserId}::text) AS has_voted,
        m.visibility               AS visibility,
        m.booking_mode             AS booking_mode,
        m.is_player_hosted         AS is_player_hosted,
        m.host_payout_state        AS host_payout_state,
        COALESCE(
          m.completed_at,
          m.scheduled_at + (COALESCE(m.duration_mins, 60) * INTERVAL '1 minute')
        ) + INTERVAL '24 hours'    AS voting_closes_at,
        COUNT(*) OVER()::int       AS total_count
      FROM matches m
      INNER JOIN users   u  ON u.id  = m.host_id
      INNER JOIN pitches p  ON p.id  = m.pitch_id
      INNER JOIN venues  v  ON v.id  = p.venue_id
      LEFT  JOIN match_players mp ON mp.match_id = m.id
      WHERE (
        ${
          currentUserId
            ? sql`
                (
                  m.status IN ('Open', 'Full', 'InProgress')
                  AND (m.scheduled_at + (COALESCE(m.duration_mins, 60) * INTERVAL '1 minute')) >= NOW()
                )
                OR (
                  -- Recently-completed matches the user played in stay visible
                  -- while the POTM voting window (24h after the effective
                  -- completion) is still open, even after midnight. Status is
                  -- pinned to 'Completed': a FUTURE Cancelled match with NULL
                  -- completed_at would otherwise satisfy the COALESCE time
                  -- window and leak into the feed (demo seed regression).
                  -- Keep in sync with VOTING_WINDOW_HOURS and effectiveCompletedAt().
                  m.status = 'Completed'
                  AND COALESCE(m.completed_at, m.scheduled_at + (COALESCE(m.duration_mins, 60) * INTERVAL '1 minute')) >= NOW() - INTERVAL '24 hours'
                  AND (mp.user_id = ${currentUserId}::text OR m.host_id = ${currentUserId}::text)
                )
              `
            : sql`
                m.status IN ('Open', 'Full', 'InProgress')
                AND (m.scheduled_at + (COALESCE(m.duration_mins, 60) * INTERVAL '1 minute')) >= NOW()
              `
        }
      )
        -- Visibility: private matches are hidden from discovery feeds for
        -- everyone except their own host/participants (invite-link only).
        -- EXISTS subquery — aggregates are not allowed in WHERE.
        AND (
          m.visibility = 'public'
          OR m.host_id = ${currentUserId ?? null}::text
          OR EXISTS (
            SELECT 1 FROM match_players mpv
            WHERE mpv.match_id = m.id AND mpv.user_id = ${currentUserId ?? null}::text
          )
        )
        ${dateClause}
        ${timeClause}
        ${formatClause}
        ${genderClause}
        ${priceClause}
        ${venueClause}
        ${neighborhoodClause}
      GROUP BY m.id, u.id, p.id, v.id
      ORDER BY
        ${
          hasCoords
            ? sql`distance_m ASC NULLS LAST, m.scheduled_at ASC`
            : sql`m.scheduled_at ASC`
        }
      LIMIT ${limit ?? 50}
      OFFSET ${offset ?? 0}
    `);

    // Envelope contract (P1-19): total_count is the pre-LIMIT match count
    // (window function, computed after WHERE/GROUP BY), so the client can
    // page without a second COUNT query. hasMore ⇒ another page exists.
    const list = rows as unknown as (NearbyMatchRow & { total_count?: number })[];
    const total = typeof list[0]?.total_count === 'number' ? list[0].total_count : undefined;
    const items = list.map(({ total_count: _tc, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
    return {
      matches: items as NearbyMatchRow[],
      total,
      hasMore: (offset ?? 0) + items.length < (total ?? 0),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Match Engine — price calculation
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Calculates the price per player.
   *
   * Formula: (pitchCost / (players - 1)) + platformMargin
   *
   * The platform margin is read from `app_settings` (`platform_margin_sar`)
   * so admins can tune pricing from the Settings screen without a redeploy.
   *
   * @param pitchCostSar  Total hourly pitch rental cost in SAR.
   * @param players       Expected number of players (must be ≥ 2).
   */
  async calculatePricePerPlayer(pitchCostSar: number, players: number): Promise<number> {
    if (players < 2) {
      throw new BadRequestException('A match requires at least 2 players.');
    }
    const margin = await this.settings.getNumber('platform_margin_sar', PLATFORM_MARGIN_SAR);
    const raw = pitchCostSar / (players - 1) + margin;
    return round2(raw); // round up to 2 d.p.
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Single match detail (with relations)
  // ─────────────────────────────────────────────────────────────────────────

  async findOne(matchId: string, viewerId?: string) {
    const match = await this.db.query.matches.findFirst({
      where: eq(matches.id, matchId),
      with: {
        host: {
          columns: {
            id: true,
            full_name: true,
            handle: true,
            avatar_url: true,
            karma_score: true,
          },
        },
        pitch: {
          with: {
            venue: {
              columns: {
                name: true,
                city: true,
                address: true,
                amenities: true,
              },
            },
          },
        },
        players: {
          with: {
            user: {
              columns: {
                id: true,
                full_name: true,
                handle: true,
                avatar_url: true,
              },
            },
          },
        },
        messages: {
          with: {
            user: {
              columns: {
                id: true,
                full_name: true,
                avatar_url: true,
              },
            },
          },
          orderBy: (msg, { asc }) => [asc(msg.created_at)],
        },
        // P1-17: queue rows for the CTA (count + viewer position), computed
        // below in JS and stripped from the payload — queuer user_ids must
        // not leak to players.
        waitlist: true,
      },
    });

    if (!match) {
      throw new NotFoundException(`Match ${matchId} not found.`);
    }

    // Apply virtual status — past matches show as Completed (or Cancelled
    // under the underfill rule: below min_players when time expired).
    match.status = MatchesService.resolveEffectiveStatus({
      status: match.status,
      scheduled_at: match.scheduled_at,
      duration_mins: match.duration_mins ?? 60,
      completed_at: match.completed_at,
      min_players: match.min_players,
      // Defensive read — findOne's findFirst always includes the players
      // relation, but partial rows (unit-test mocks, future select narrowing)
      // may omit it. Undefined → resolveEffectiveStatus's documented safe
      // default (rule cannot engage), mirroring the waitlist read below.
      total_players: match.players?.length,
    }) as typeof match.status;

    // Access control (P0-1): chat is members-only — the WS layer already enforces
    // membership on every chat path (join-lobby, send-message); the REST read path
    // must match. Non-member viewers (invite-link holders browsing a private match,
    // or the public browsing an open one) still get full match metadata, but the
    // embedded chat history is stripped. Internal callers pass no viewer and are
    // unaffected.
    if (viewerId) {
      const isMember = await this.isMatchMember(matchId, viewerId);
      if (!isMember) {
        match.messages = [];
      }
    }

    // P1-17: derive the waitlist snapshot for the CTA and strip the raw queue
    // rows (queuer user_ids are private — hosts use GET /matches/:id/waitlist).
    const queueRows = (match as typeof match & { waitlist?: Array<{ user_id: string; position: number }> })
      .waitlist ?? [];
    delete (match as Record<string, unknown>).waitlist;
    const wlCount = queueRows.length;
    const wlYourPos = viewerId
      ? queueRows.find((q) => q.user_id === viewerId)?.position ?? null
      : null;

    const result = match as typeof match & {
      waitlist_count: number;
      your_waitlist_position: number | null;
    };
    result.waitlist_count = wlCount;
    result.your_waitlist_position = wlYourPos;
    return result;
  }

  /**
   * Membership probe shared by REST chat reads. Host counts as a member.
   */
  private async isMatchMember(
    matchId: string,
    userId: string,
  ): Promise<boolean> {
    const [membership] = await this.db
      .select({ id: match_players.id })
      .from(match_players)
      .where(
        and(
          eq(match_players.match_id, matchId),
          eq(match_players.user_id, userId),
        ),
      )
      .limit(1);
    return Boolean(membership);
  }

  /**
   * Minimal match projection for the ICS/calendar route (P2-22, run #13).
   * Private matches are MEMBERS-ONLY here — unlike findOne, whose metadata
   * stays readable for invite-link holders. A calendar file/redirect carries
   * the title + venue ADDRESS and leaves the user's control (downloaded or
   * handed to Google), so it is an export, not a page view: the venue address
   * must not leak to non-members. Public matches need no membership.
   */
  async getCalendarMatch(matchId: string, viewerId: string) {
    const match = await this.db.query.matches.findFirst({
      where: eq(matches.id, matchId),
      columns: {
        id: true,
        title: true,
        match_type: true,
        gender_rule: true,
        scheduled_at: true,
        duration_mins: true,
        visibility: true,
        host_id: true,
      },
      with: {
        pitch: {
          with: {
            venue: {
              columns: { name: true, address: true },
            },
          },
        },
      },
    });

    if (!match) {
      throw new NotFoundException(`Match ${matchId} not found.`);
    }

    if (match.visibility === 'private' && match.host_id !== viewerId) {
      const isMember = await this.isMatchMember(matchId, viewerId);
      if (!isMember) {
        throw new ForbiddenException(
          'This match is private — only its players can export the calendar.',
        );
      }
    }

    return match;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Join a match (add player to roster)
  // ─────────────────────────────────────────────────────────────────────────

  async joinMatch(
    userId: string,
    matchId: string,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const joinResult = await this.db.transaction(async (tx) => {
      // 1. Verify match exists and is Open — FOR UPDATE row lock serializes
      //    concurrent joins (P2-49 overbook race, run #37): the spot count
      //    below can no longer be read by two txs at once. Lock ORDER:
      //    matches row first (same as cancelMatch/removePlayer) — join never
      //    touches pitch_slots, so no cycle with rescheduleMatch's slot locks.
      const [match] = await tx
        .select({
          id: matches.id,
          status: matches.status,
          max_players: matches.max_players,
          price_per_player: matches.price_per_player,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      // Allow joining if Open, Full, or InProgress with spots available
      if (match.status !== 'Open' && match.status !== 'Full' && match.status !== 'InProgress') {
        throw new BadRequestException('This match is no longer open for joining.');
      }
      if (match.status === 'Full') {
        // Stale Full status — revert to Open before allowing join.
        // P2-49 (run #36): premise-predicated — only while STILL Full; a
        // concurrent cancel between our read and this write must not be
        // resurrected to Open.
        await tx
          .update(matches)
          .set(withTimestamp({ status: 'Open' }))
          .where(and(eq(matches.id, matchId), eq(matches.status, 'Full')));
      }

      // 2. Check user is not already in match_players
      const [existing] = await tx
        .select({ id: schema.match_players.id })
        .from(schema.match_players)
        .where(
          sql`${schema.match_players.match_id} = ${matchId} AND ${schema.match_players.user_id} = ${userId}`,
        )
        .limit(1);

      if (existing) {
        throw new BadRequestException('You have already joined this match.');
      }

      // 3. Check spots available
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.match_players)
        .where(eq(schema.match_players.match_id, matchId));

      if (count >= match.max_players) {
        throw new BadRequestException('Match is full.');
      }

      // 4. Auto-assign team: alternate Home/Away so players fill evenly.
      //    Host is always 'Home'. Joiners go to the team with fewer players.
      const [{ homeCount }] = await tx
        .select({ homeCount: sql<number>`count(*)::int` })
        .from(schema.match_players)
        .where(
          sql`${schema.match_players.match_id} = ${matchId} AND ${schema.match_players.team} = 'Home'`,
        );
      const [{ awayCount }] = await tx
        .select({ awayCount: sql<number>`count(*)::int` })
        .from(schema.match_players)
        .where(
          sql`${schema.match_players.match_id} = ${matchId} AND ${schema.match_players.team} = 'Away'`,
        );

      const assignedTeam = homeCount <= awayCount ? 'Home' : 'Away';

      // 5. Insert match_players row with team assignment. RETURNING gives the
      //    roster-episode id — the fee idempotency key derives from it
      //    (per-EPISODE, never {match,user}: run #20 lesson).
      const [episode] = await tx
        .insert(schema.match_players)
        .values({
          match_id: matchId,
          user_id: userId,
          is_host: false,
          team: assignedTeam,
          no_show: false,
        })
        .returning({ id: schema.match_players.id });

      if (!episode) {
        throw new InternalServerErrorException('Join did not produce a roster row.');
      }

      // 6. P1-17: a queued player who lands a seat by hand leaves the queue —
      // otherwise promoteNextInTx would later seat them a second time.
      const [queued] = await tx
        .select({ position: schema.match_waitlist.position })
        .from(schema.match_waitlist)
        .where(
          sql`${schema.match_waitlist.match_id} = ${matchId} AND ${schema.match_waitlist.user_id} = ${userId}`,
        )
        .limit(1);
      if (queued) {
        await tx
          .delete(schema.match_waitlist)
          .where(
            sql`${schema.match_waitlist.match_id} = ${matchId} AND ${schema.match_waitlist.user_id} = ${userId}`,
          );
        await tx
          .update(schema.match_waitlist)
          .set({ position: sql`${schema.match_waitlist.position} - 1` })
          .where(
            sql`${schema.match_waitlist.match_id} = ${matchId} AND ${schema.match_waitlist.position} > ${queued.position}`,
          );
      }

      // 6. If last spot, mark Full — premise-predicated (P2-49, run #36):
      // only flip while the row is still Open; a concurrent cancel/complete
      // between read and write must not be overwritten.
      if (count + 1 >= match.max_players) {
        await tx
          .update(matches)
          .set(withTimestamp({ status: 'Full' }))
          .where(and(eq(matches.id, matchId), eq(matches.status, 'Open')));
      }

      // ── 7. Slice 2 (player-host-responsibility): charge the fee INSIDE the
      // same transaction. Payment failure = NO seat: everything above rolls
      // back, so a roster row can never exist without its matching charge.
      // Only JOINERS are charged here — the host fronts the pitch cost at
      // createMatch and collects the fee pool as payout at completion (slice 3).
      // Idempotency key is per-EPISODE (run #20 lesson: never {match,user},
      // which 500s on a legal join→leave→rejoin).
      const price = Number(match.price_per_player ?? 0);
      let feeTransactionId: string | null = null;
      let idempotentReplay = false;

      if (price > 0) {
        if (!idempotencyKey) {
          throw new BadRequestException(
            'idempotencyKey is required to join a paid match.',
          );
        }
        const feeKey = `join:${episode.id}:${idempotencyKey}`;
        const charged = await chargeMatchFeeTx(tx, userId, matchId, price, feeKey);
        if (charged === 'REPLAYED') {
          // Retried request (e.g. client timeout after commit): seat already
          // exists (the uniqueness check above passed) — report, don't re-charge.
          idempotentReplay = true;
        } else {
          feeTransactionId = charged;
          // Per-episode fee snapshot (0040) — drives slice-4 refunds/forfeit.
          await tx
            .update(schema.match_players)
            .set({ fee_paid_sar: price.toFixed(2) })
            .where(eq(schema.match_players.id, episode.id));
        }
      }

      return { episodeId: episode.id, feeTransactionId, idempotentReplay };
    });

    // Return fully populated match with relations (API Contract Rule §2)
    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastRosterUpdate(matchId, updatedMatch);
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on joinMatch: ${(err as Error).message}`);
    }

    // Fan out "joined_match" to the host + other participants (fire-and-forget).
    const participants = await this.db
      .select({ user_id: match_players.user_id })
      .from(match_players)
      .where(eq(match_players.match_id, matchId));
    await this.activitiesService
      .record({
        actorId: userId,
        verb: 'joined_match',
        matchId,
        recipients: participants.map((p) => p.user_id),
      })
      // P2-169 (run #115): logged + Sentry'd, not swallowed.
      .catch((err: unknown) =>
        reportFanOutError('matches.joined-activity', err),
      );

    return { updatedMatch, join: joinResult };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Leave a match (remove player from roster)
  // ─────────────────────────────────────────────────────────────────────────

  async leaveMatch(userId: string, matchId: string) {
    // Set inside the tx when this withdrawal drops the roster below minimum —
    // drives the immediate host re-nudge after commit.
    let needsRenudge: { hostId: string; needed: number } | null = null;
    // P1-17: set inside the tx when a queue head was promoted into the freed
    // spot — drives the post-commit notification.
    let promoted: WaitlistPromotion | null = null;
    // Run #200 (P2-347): underfunded-head evictions collected in-tx,
    // notified post-commit — never silent.
    let evicted: WaitlistEviction[] = [];
    // Slice 4: refund outcome for the leaver's fee row (null = no fee row).
    // Re-annotated to defeat TS closure-narrowing (assigned inside the tx cb).
    let leaveRefundOutcome = null as
      | 'refunded'
      | 'backfilled_refunded'
      | 'forfeited'
      | null;
    // P2-193 (run #155): the fee snapshot to quote in the leaver's refund push
    // (null outcome ⇒ no push). Assigned in-tx, read post-commit.
    let leaveRefundSar: string | null = null;
    await this.db.transaction(async (tx) => {
      // 0. Lock the match row FIRST (P2-49, run #37) — serializes against
      //     concurrent joins/removePlayers so the roster count read below and
      //     the Full→Open flip can't interleave with a join's count-then-insert.
      //     Same lock order as cancelMatch/joinMatch (matches row first).
      //     Raw sql with ::text cast — varchar(36) ids, never ::uuid.
      await tx.execute(
        sql`SELECT id FROM matches WHERE id = ${matchId}::text FOR UPDATE`,
      );

      // 1. Verify user is in the match (fee snapshot comes with the row —
      // slice 4: the refund engine needs the per-episode amount + id).
      const [membership] = await tx
        .select({
          id: schema.match_players.id,
          is_host: schema.match_players.is_host,
          fee_paid_sar: schema.match_players.fee_paid_sar,
        })
        .from(schema.match_players)
        .where(
          sql`${schema.match_players.match_id} = ${matchId} AND ${schema.match_players.user_id} = ${userId}`,
        )
        .limit(1);

      if (!membership) {
        throw new BadRequestException('You are not a member of this match.');
      }

      if (membership.is_host) {
        throw new BadRequestException(
          'Host cannot leave the match. Cancel the match instead.',
        );
      }

      // Terminal-state guard (2026-09-11 Al-Nakheel incident): once a match
      // is Completed or Cancelled the roster is the attendance/audit record
      // — a post-facto leave would mutate it (games-played, no-show stats,
      // POTM eligibility) and, worse, could shrink a legitimately-played
      // roster BELOW min_players, disguising a real match as an underfill
      // stranded row. removePlayer has blocked InProgress/Completed since
      // P1-24; leaveMatch now blocks the terminal states too (InProgress
      // stays leavable — mid-game withdrawals are a documented product
      // behaviour and the refund engine already treats them as forfeits).
      const [statusRow] = await tx
        .select({ status: matches.status })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);
      if (!statusRow) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }
      if (statusRow.status === 'Completed' || statusRow.status === 'Cancelled') {
        throw new BadRequestException(
          'This match has ended — the roster is final and cannot be changed.',
        );
      }

      // 2. Remove from match_players
      await tx
        .delete(schema.match_players)
        .where(
          sql`${schema.match_players.match_id} = ${matchId} AND ${schema.match_players.user_id} = ${userId}`,
        );

      // 3. If match was Full, revert to Open. Also capture host/min info so
      //    the post-tx underfill re-nudge can fire when the total drops below
      //    minimum (armed hourly nudge resets → host hears about it now).
      //    scheduled_at feeds the slice-4 refund window.
      const [match] = await tx
        .select({
          status: matches.status,
          host_id: matches.host_id,
          min_players: matches.min_players,
          scheduled_at: matches.scheduled_at,
          total_players: sql<number>`(SELECT COUNT(*)::int FROM ${schema.match_players} mp WHERE mp.match_id = ${matches.id})`,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);

      if (match?.status === 'Full') {
        // P2-49 (run #36): premise-predicated like removePlayer — a concurrent
        // join's Full→Open flip between read and write is not reverted.
        await tx
          .update(matches)
          .set(withTimestamp({ status: 'Open' }))
          .where(and(eq(matches.id, matchId), eq(matches.status, 'Full')));
      }

      // 4. Slice 4 — CONDITIONAL REFUND ENGINE + the EXACTLY-ONE queue
      //    promotion for this freeing path (S4 regression: two calls seat
      //    past capacity). Owner rule (DECISIONS.md 2026-11-11, D-20261110-06):
      //    ≥12h to kickoff         → 100% refund, always.
      //    <12h AND waitlist exists → 100% refund (queue head backfills, paid).
      //    <12h AND no backfill     → fee forfeited to the host (ToS-stated).
      //    Per-episode ledger keys (run #20 lesson). All inside THIS tx.
      const feeSar = membership.fee_paid_sar ? parseFloat(membership.fee_paid_sar) : 0;
      if (feeSar > 0 && match) {
        const hoursToKickoff =
          (match.scheduled_at.getTime() - Date.now()) / 3_600_000;

        if (hoursToKickoff >= REFUND_WINDOW_HOURS) {
          await creditWalletTx(
            tx,
            userId,
            feeSar,
            `refund-join-${membership.id}`,
            'REFUND',
            matchId,
          );
          leaveRefundOutcome = 'refunded';
          leaveRefundSar = feeSar.toFixed(2);
          // Run #200 (P2-333): the ≥4h refund path also frees a PAID seat —
          // the queue head must be charged the same fee (free-seat leak
          // closed; the inside-window path below already did this).
          const result = await this.waitlist.promoteNextInTx(tx, matchId, {
            feePriceSar: feeSar,
          });
          // Defensive unwrap: harness stubs may return null (same
          // partial-row-mock contract as waitlist ?? []).
          promoted = result?.promotion ?? null;
          // Concat (matches the inside-window/free branches below): never
          // let a future second promote call after this one silently drop
          // earlier evictions (run #202 Reviewer-A consistency note).
          evicted = evicted.concat(result?.evicted ?? []);
        } else {
          // Inside the window: refund ONLY on a paid backfill.
          const backfillResult = await this.waitlist.promoteNextInTx(tx, matchId, {
            feePriceSar: feeSar,
          });
          const backfill = backfillResult?.promotion ?? null;
          evicted = evicted.concat(backfillResult?.evicted ?? []);
          if (backfill) {
            await creditWalletTx(
              tx,
              userId,
              feeSar,
              `refund-join-${membership.id}`,
              'REFUND',
              matchId,
            );
            leaveRefundOutcome = 'backfilled_refunded';
            leaveRefundSar = feeSar.toFixed(2);
            promoted = backfill;
          } else {
            // No queue: forfeit to the host (anti-abuse, ToS §refunds).
            // ADJUSTMENT, not REFUND (run #157): a forfeit is not money
            // returned to its payer — typing it REFUND inflated refund-volume
            // queries and misread the money map. referenceId normalized to a
            // bare episode id (reference_id consumers join on id columns, not
            // prefixed labels); the episode stays recoverable via the
            // host-forfeit-<episode> ledger key.
            await creditWalletTx(
              tx,
              match.host_id,
              feeSar,
              `host-forfeit-${membership.id}`,
              'ADJUSTMENT',
              membership.id,
            );
            leaveRefundOutcome = 'forfeited';
          }
        }
      } else {
        // Free match / legacy row: no money moves, queue fills as before.
        const freeResult = await this.waitlist.promoteNextInTx(tx, matchId);
        promoted = freeResult?.promotion ?? null;
        evicted = evicted.concat(freeResult?.evicted ?? []);
      }

      // Below minimum after this withdrawal → re-arm the hourly nudge clock
      // so the scheduler's next tick may nudge again, and remember the state
      // for the immediate post-tx notification. Skipped when the waitlist
      // refilled the spot (roster is back at capacity).
      if (
        !promoted &&
        match &&
        match.min_players > 0 &&
        match.total_players < match.min_players
      ) {
        await tx
          .update(matches)
          .set(withTimestamp({ last_nudge_at: null }))
          .where(eq(matches.id, matchId));
        needsRenudge = {
          hostId: match.host_id,
          needed: match.min_players - match.total_players,
        };
      }
    });

    // P1-17: bell + WS for the promoted player (fire-and-forget after commit).
    if (promoted) {
      await this.waitlist.notifyPromotion(promoted, matchId);
    }
    // Run #200 (P2-347): evicted (underfunded) heads learn they left the
    // queue — never silent. Fire-and-forget; a notify failure never fails
    // the committed leave.
    for (const e of evicted as WaitlistEviction[]) {
      await this.waitlist.notifyWaitlistRemoval(e.userId, matchId, e.matchTitle);
    }

    // Underfill re-nudge: tell the host immediately that the match dropped
    // below minimum (bell + push). Best-effort. (Re-annotate to defeat TS
    // closure-narrowing: the assignment happens inside the tx callback.)
    const renudge = needsRenudge as { hostId: string; needed: number } | null;
    if (renudge) {
      const [hostMatch] = await this.db
        .select({ title: matches.title })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);
      try {
        await this.activitiesService.record({
          actorId: userId,
          verb: 'host_underfilled_nudge',
          matchId,
          recipients: [renudge.hostId],
          excludeActor: false,
        });
        await this.notificationsService.sendPushToUsers([renudge.hostId], {
          key: 'players_needed_renudge', // P2-8: text localized per subscriber
          vars: { title: hostMatch?.title ?? 'Match', needed: renudge.needed },
          // Run #70: own semantic type (was borrowed 'match-chat' — tag collision).
          data: { type: 'players_needed_renudge', matchId },
        });
      } catch (err) {
        this.logger.error(`Underfill re-nudge failed for ${matchId}: ${(err as Error).message}`);
      }
    }

    // P2-193 (run #155): the leaver's refund gets a push quoting the exact
    // amount — forfeits deliberately push nothing (ToS-stated anti-abuse;
    // a "you lost your fee" push is a support-magnet, the leave API response
    // already carries your_leave_refund='forfeited').

    // Return fully populated match with relations (API Contract Rule §2),
    // plus the leaver's refund outcome so the PWA can toast the exact rule
    // that applied (refunded / backfilled_refunded / forfeited / null).
    // P1-70 (security audit run-5 R5-1): the leaver's sockets leave the
    // match room BEFORE the roster broadcast — join-lobby gates membership
    // only once, so without this they'd keep receiving lobby fan-out.
    // evictFromMatch swallows its own errors (never fails the leave).
    await this.appGateway.evictFromMatch(matchId, userId);

    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastRosterUpdate(matchId, updatedMatch);
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on leaveMatch: ${(err as Error).message}`);
    }
    if (leaveRefundOutcome && leaveRefundSar) {
      try {
        await this.notificationsService.sendPushToUsers([userId], {
          key: 'refund_credited',
          vars: { title: updatedMatch.title, amount: leaveRefundSar },
          data: { type: 'refund-credited', matchId },
        });
      } catch (err) {
        this.logger.error(`refund_credited push failed for leave ${matchId}: ${(err as Error).message}`);
      }
    }
    return { ...updatedMatch, your_leave_refund: leaveRefundOutcome };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Create a new match (host)
  // ─────────────────────────────────────────────────────────────────────────

  async createMatch(
    hostId: string,
    dto: {
      pitch_id: string;
      title: string;
      match_type: typeof schema.matchTypeEnum.enumValues[number];
      gender_rule: typeof schema.genderRuleEnum.enumValues[number];
      scheduled_at: string;
      duration_mins: number;
      max_players: number;
      pitchCostSar?: number;
      booking_mode?: 'koralink' | 'self';
      booking_slot_id?: string;
      visibility?: 'public' | 'private';
      // Player-host responsibility: mandatory acceptance of the hosting terms
      // (responsibility split + payout-on-completion + refund policy).
      acceptedHostingTerms?: boolean;
      // P1-64: create N weekly instances (koralink only). Omit or 1 = single.
      repeat_weeks?: number;
    },
  ) {
    // Consent gate (cycle player-host-responsibility): NO booking without the
    // host accepting the hosting terms — enforced BEFORE any write, BOTH modes
    // (self-booked hosts run everything; koralink-booked hosts run the match).
    if (!dto.acceptedHostingTerms) {
      throw new BadRequestException({
        message: 'Hosting terms must be accepted before booking.',
        code: 'HOSTING_TERMS_REQUIRED',
      });
    }

    // P1-64: recurring matches reuse KoraLink-managed pitch_slots — a
    // self-booked host has no slots for us to reserve on later weeks.
    const repeatWeeks = dto.repeat_weeks ?? 1;
    if ((dto.booking_mode ?? 'koralink') === 'self' && repeatWeeks > 1) {
      throw new BadRequestException('Recurring matches require KoraLink booking.');
    }

    // Validate pitch exists and fetch venue location + hourly rate.
    // The pitch cost is DERIVED server-side from hourly_rate × duration — the
    // client-supplied `pitchCostSar` is ignored (single source of truth).
    const [pitch] = await this.db
      .select({
        id: schema.pitches.id,
        venueLocation: schema.venues.location,
        hourlyRate: schema.pitches.hourly_rate,
        size: schema.pitches.size,
      })
      .from(schema.pitches)
      .innerJoin(schema.venues, eq(schema.pitches.venue_id, schema.venues.id))
      .where(eq(schema.pitches.id, dto.pitch_id))
      .limit(1);

    if (!pitch) {
      throw new NotFoundException(`Pitch ${dto.pitch_id} not found.`);
    }

    // Capacity standardisation (owner directive 2026-09-06): capacity is
    // DERIVED from the pitch format, never the client — same rule as the
    // pitch-cost derivation. `dto.max_players` is accepted for wire
    // back-compat but ignored. The DB trigger (migration 0034) is the
    // backstop for any non-API write path.
    const capacity = capacityForPitchSize(pitch.size);

    // Product default — matches the PWA form default and the DB column
    // default: an omitted booking_mode means KoraLink books the pitch.
    const bookingMode = dto.booking_mode ?? 'koralink';
    const visibility = dto.visibility ?? 'public';
    // P2-168 (run #115): exact-cents derivation on create too — same helper
    // as the reschedule path so both write paths share one money rule.
    const pitchCostSar = pitchCostFromHourlyRate(
      pitch.hourlyRate,
      dto.duration_mins,
    );
    const pricePerPlayer = await this.calculatePricePerPlayer(
      pitchCostSar,
      capacity,
    );
    // Underfill protection: minimum total players (host included) needed for
    // the match to be played. Always even, max−2 by product rule
    // (5v5→8, 7v7→12, 11v11→20), floored at 2. Server-authoritative —
    // the client never sets it. Computed from the DERIVED capacity.
    const minPlayers = MatchesService.minPlayersFor(capacity);

    // Booker distinction (cycle player-host-responsibility): persist whether the
    // host is a PLAYER at create time — labeling must never depend on a read-time
    // role JOIN. A player-hosted match with a positive per-player price is a fee
    // match → the host payout is HELD until completion.
    const [host] = await this.db
      .select({ role: schema.users.role })
      .from(schema.users)
      .where(eq(schema.users.id, hostId))
      .limit(1);
    const isPlayerHosted = host?.role === 'Player';
    const hostPayoutState: (typeof schema.hostPayoutStateEnum.enumValues)[number] =
      isPlayerHosted && pricePerPlayer > 0 ? 'held' : 'not_applicable';

    if (bookingMode === 'koralink' && repeatWeeks > 1) {
      return this.createRecurringMatches(hostId, dto, repeatWeeks, {
        pitchLocation: pitch.venueLocation,
        capacity,
        minPlayers,
        pitchCostSar,
        pricePerPlayer,
        isPlayerHosted,
        hostPayoutState,
        visibility,
      });
    }

    const created = await this.db.transaction(async (tx) => {
      // ── Atomic slot booking (koralink mode) ────────────────────
      if (bookingMode === 'koralink') {
        if (!dto.booking_slot_id) {
          throw new BadRequestException('booking_slot_id is required for koralink mode');
        }

        const [slot] = await tx.execute(sql`
          SELECT id, is_booked, slot_date, start_time, pitch_id FROM pitch_slots
          WHERE id = ${dto.booking_slot_id}::text
          FOR UPDATE
        `) as unknown as [{ id: string; is_booked: boolean; slot_date: string; start_time: string; pitch_id: string }];

        if (!slot) {
          throw new NotFoundException(`Slot ${dto.booking_slot_id} not found`);
        }

        // P2-174 (PR-Agent, run #120): the slot MUST belong to the pitch being
        // priced — same financial-integrity guard as createRecurringMatches
        // and rescheduleMatch. Without it a crafted payload pairs pitch B's
        // slot id with pitch A's derived hourly rate, booking A's inventory
        // at the wrong price and stamping a corrupt cross-pitch booking_slot_id.
        if (slot.pitch_id !== dto.pitch_id) {
          throw new BadRequestException('Slot does not belong to this pitch.');
        }

        if (slot.is_booked) {
          throw new ConflictException({
            message: 'This slot has already been booked by another host',
            code: 'SLOT_TAKEN',
          });
        }

        // Publish-time past-slot guard (owner directive 2026-09-18): a slot
        // whose start has passed must never be bookable, even from a stale
        // client that rendered it minutes ago. Strictly-future starts only —
        // the EXACT mirror of the getPitchSlots today filter (start_time >
        // now), so everything the picker lists is bookable and everything it
        // hides is rejected here.
        const todayKey = riyadhDateKey();
        const slotStartMin = String(slot.start_time).slice(0, 5); // "HH:MM" from "HH:MM:SS"
        const started =
          slot.slot_date < todayKey ||
          (slot.slot_date === todayKey && slotStartMin <= riyadhTimeNow());
        if (started) {
          throw new ConflictException({
            message: `This slot has already started. Pick an upcoming slot (slot_date=${slot.slot_date}, start=${slotStartMin}, now=${riyadhTimeNow()} Riyadh).`,
            code: 'SLOT_STARTED',
          });
        }
      }

      // 1. Create the match
      const [match] = await tx
        .insert(matches)
        .values({
          host_id: hostId,
          pitch_id: dto.pitch_id,
          title: dto.title,
          match_type: dto.match_type,
          gender_rule: dto.gender_rule,
          scheduled_at: new Date(dto.scheduled_at),
          duration_mins: dto.duration_mins,
          price_per_player: pricePerPlayer.toString(),
          pitch_cost_sar: pitchCostSar.toString(),
          max_players: capacity,
          min_players: minPlayers,
          is_player_hosted: isPlayerHosted,
          host_payout_state: hostPayoutState,
          host_accepted_terms_at: new Date(),
          status: 'Open',
          visibility,
          booking_mode: bookingMode,
          booking_slot_id: bookingMode === 'koralink' ? dto.booking_slot_id : null,
          // Inherit venue location so geo-discovery works for user-created matches
          ...(pitch.venueLocation ? { location: pitch.venueLocation } : {}),
        })
        .returning();

      // 2. Mark slot as booked (koralink mode)
      if (bookingMode === 'koralink' && dto.booking_slot_id) {
        await tx
          .update(pitch_slots)
          .set(withTimestamp({ is_booked: true, booked_match_id: match.id }))
          .where(eq(pitch_slots.id, dto.booking_slot_id));

        // 2b. Deduct pitch cost from host wallet (koralink mode).
        //
        // The host's users row is NOT row-locked (only pitch_slots is), so a
        // plain SELECT-then-UPDATE would race when the same host books two
        // different slots concurrently: both reads pass, both writes commit,
        // wallet_balance goes negative. Same fix class as P0-4 (run #13
        // auto-cancel) and P2-39 (run #22 admin refund): move the integrity
        // guard INSIDE the row update so the database enforces it, then read
        // back the failing row only when zero rows updated (for the error
        // message). A numeric `>=` predicate keeps the comparison in SQL.
        if (pitchCostSar > 0) {
          const deducted = await tx
            .update(users)
            .set({
              wallet_balance: sql`${users.wallet_balance} - ${pitchCostSar.toString()}`,
              updated_at: new Date(),
            })
            .where(
              and(
                eq(users.id, hostId),
                sql`${users.wallet_balance} >= ${pitchCostSar.toString()}`,
              ),
            )
            .returning({ wallet_balance: users.wallet_balance });

          if (deducted.length === 0) {
            // Either the host is gone (rare) or the balance is too low.
            // Re-read for a meaningful error message; the re-read is best-
            // effort (the row could be deleted in the gap) so default '0'.
            const [user] = await tx
              .select({ wallet_balance: users.wallet_balance })
              .from(users)
              .where(eq(users.id, hostId))
              .limit(1);

            this.logger.warn(
              `koralink_wallet_insufficient hostId=${hostId} required=${pitchCostSar} slotId=${dto.booking_slot_id ?? 'n/a'}`,
              MatchesService.name,
            );

            // P2-373: stable machine code — the PWA classifies on this, never
            // on the English message (stale bundles / copy edits can't break it).
            throw new BadRequestException({
              message: `Insufficient wallet balance. Required: SAR ${pitchCostSar.toFixed(2)}, Available: SAR ${parseFloat(user?.wallet_balance ?? '0').toFixed(2)}`,
              code: 'WALLET_INSUFFICIENT',
            });
          }

          // Record ledger entry — only reached when the deduct succeeded,
          // and the slot-booking-<slotId> idempotency key keeps concurrent
          // retried POSTs from double-inserting.
          await tx.insert(schema.transactions).values({
            user_id: hostId,
            type: 'DEBIT',
            amount: pitchCostSar.toString(),
            reference_type: 'PITCH_BOOKING',
            reference_id: dto.booking_slot_id,
            idempotency_key: `slot-booking-${dto.booking_slot_id}`,
            status: 'Completed',
          });
        }
      }

      // 3. Add host to match_players
      await tx.insert(schema.match_players).values({
        match_id: match.id,
        user_id: hostId,
        is_host: true,
        team: 'Home',
      });

      return match;
    });

    // Fetch complete match with host relation so the frontend gets full_name etc.
    const fullMatch = await this.findOne(created.id);

    this.logger.log(
      `match_created matchId=${created.id} bookingMode=${bookingMode} pitchCostSar=${pitchCostSar} pricePerPlayer=${pricePerPlayer} maxPlayers=${dto.max_players}`,
      MatchesService.name,
    );

    // Fan out "created_match" to the host's followers (fire-and-forget).
    // Private matches NEVER fan out — they must stay invisible to
    // non-participants in every feed (product rule US3).
    if ((dto.visibility ?? 'public') === 'public') {
      const followers = await this.db
        .select({ follower_id: schema.follows.follower_id })
        .from(schema.follows)
        .where(eq(schema.follows.following_id, hostId));
      await this.activitiesService
        .record({
          actorId: hostId,
          verb: 'created_match',
          matchId: created.id,
          recipients: followers.map((f) => f.follower_id),
        })
        // P2-169 (run #115): logged + Sentry'd, not swallowed.
        .catch((err: unknown) =>
          reportFanOutError('matches.created-activity', err),
        );
    }

    return fullMatch;
  }

  /**
   * P1-64 — recurring matches. Books the anchor slot plus the same pitch +
   * start_time on each of the next N-1 weeks, all-or-nothing in ONE
   * transaction: every slot is locked, re-verified, booked, and debited
   * (per-slot ledger key) exactly like the single koralink path. Returns the
   * FIRST instance (unchanged response shape); later instances surface in
   * My Games.
   */
  private async createRecurringMatches(
    hostId: string,
    dto: {
      pitch_id: string;
      title: string;
      match_type: typeof schema.matchTypeEnum.enumValues[number];
      gender_rule: typeof schema.genderRuleEnum.enumValues[number];
      duration_mins: number;
      booking_slot_id?: string;
    },
    repeatWeeks: number,
    ctx: {
      pitchLocation: unknown;
      capacity: number;
      minPlayers: number;
      pitchCostSar: number;
      pricePerPlayer: number;
      isPlayerHosted: boolean;
      hostPayoutState: (typeof schema.hostPayoutStateEnum.enumValues)[number];
      visibility: 'public' | 'private';
    },
  ) {
    if (!dto.booking_slot_id) {
      throw new BadRequestException('booking_slot_id is required for koralink mode');
    }

    type SlotRow = { id: string; slot_date: string; start_time: string; is_booked: boolean };

    // PR-Agent r2: under raw postgres-js parsers a PG DATE arrives as a JS
    // Date (UTC midnight of the calendar date). Through the app's drizzle
    // session it is the plain "YYYY-MM-DD" string (verified live run #120),
    // but keep this type-agnostic so a driver/parser change can never 500
    // the week math. Both forms collapse to the same date key.
    const asDateKey = (v: unknown): string =>
      v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

    // a. Anchor slot — the pitch + start_time every weekly repeat must match.
    const [anchor] = (await this.db.execute(sql`
   SELECT id, pitch_id, slot_date, start_time FROM pitch_slots
   WHERE id = ${dto.booking_slot_id}::text
 `)) as unknown as [{ id: string; pitch_id: string; slot_date: string; start_time: string } | undefined];
 if (!anchor) {
   throw new NotFoundException(`Slot ${dto.booking_slot_id} not found`);
 }

 // PR-Agent (run #120): the anchor slot MUST belong to the pitch being
 // priced — otherwise a crafted payload books pitch A's weekly inventory
 // at pitch B's derived hourly rate (financial mismatch + corrupt
 // cross-pitch booking_slot_id references).
 if (anchor.pitch_id !== dto.pitch_id) {
   throw new BadRequestException('Slot does not belong to this pitch.');
 }

    // b. Target dates — UTC-safe arithmetic on the Riyadh-local date string.
    const anchorDate = asDateKey(anchor.slot_date);
    const dates = [anchorDate];
    for (let w = 1; w < repeatWeeks; w++) {
      const d = new Date(anchorDate + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 7 * w);
      dates.push(d.toISOString().slice(0, 10));
    }

    // c. ONE candidates query for all N dates (anchor included).
    const candidates = (await this.db.execute(sql`
      SELECT id, slot_date, start_time, is_booked FROM pitch_slots
      WHERE pitch_id = ${anchor.pitch_id}::text
        AND start_time = ${anchor.start_time}::time
        AND slot_date IN (${sql.join(dates.map((d) => sql`${d}::date`), sql`, `)})
    `)) as unknown as SlotRow[];

    // Same strictly-future guard as the single path (getPitchSlots mirror).
    const isFuture = (slot: SlotRow) => {
      const todayKey = riyadhDateKey();
      const slotDate = asDateKey(slot.slot_date);
      const startMin = String(slot.start_time).slice(0, 5);
      return slotDate > todayKey || (slotDate === todayKey && startMin > riyadhTimeNow());
    };

    // d. Resolve every week IN DATE ORDER — first failure names its date.
    const resolved: SlotRow[] = [];
    for (const date of dates) {
      const candidate = candidates.find((c) => asDateKey(c.slot_date) === date);
      if (!candidate) {
        throw new BadRequestException(`No slot available on ${date} for a weekly repeat.`);
      }
      if (candidate.is_booked) {
        throw new ConflictException({
          message: `Slot on ${date} is already booked.`,
          code: 'SLOT_TAKEN',
        });
      }
      if (!isFuture(candidate)) {
        throw new BadRequestException({
          message: `Slot on ${date} has already started.`,
          code: 'SLOT_STARTED',
        });
      }
      resolved.push(candidate);
    }

    const { pitchCostSar } = ctx;

    // e. One transaction: lock all N, re-verify inside the lock, then book.
    const createdIds = await this.db.transaction(async (tx) => {
      const locked = (await tx.execute(sql`
        SELECT id, slot_date, start_time, is_booked FROM pitch_slots
        WHERE id IN (${sql.join(resolved.map((r) => sql`${r.id}::text`), sql`, `)})
        ORDER BY id
        FOR UPDATE
      `)) as unknown as SlotRow[];

      for (const r of resolved) {
        const date = asDateKey(r.slot_date);
        const slot = locked.find((l) => l.id === r.id);
        if (!slot) {
          throw new BadRequestException(`No slot available on ${date} for a weekly repeat.`);
        }
        if (slot.is_booked) {
          throw new ConflictException({
            message: `Slot on ${date} is already booked.`,
            code: 'SLOT_TAKEN',
          });
        }
        if (!isFuture(slot)) {
          throw new BadRequestException({
            message: `Slot on ${date} has already started.`,
            code: 'SLOT_STARTED',
          });
        }
      }

      const ids: string[] = [];
      for (const [weekIdx, slot] of resolved.entries()) {
        const slotDate = asDateKey(slot.slot_date);
        const [match] = await tx
          .insert(matches)
          .values({
            host_id: hostId,
            pitch_id: dto.pitch_id,
            title: dto.title,
            match_type: dto.match_type,
            gender_rule: dto.gender_rule,
            scheduled_at: new Date(`${slotDate}T${String(slot.start_time).slice(0, 5)}:00+03:00`),
            duration_mins: dto.duration_mins,
            price_per_player: ctx.pricePerPlayer.toString(),
            pitch_cost_sar: pitchCostSar.toString(),
            max_players: ctx.capacity,
            min_players: ctx.minPlayers,
            is_player_hosted: ctx.isPlayerHosted,
            host_payout_state: ctx.hostPayoutState,
            host_accepted_terms_at: new Date(),
            status: 'Open',
            visibility: ctx.visibility,
            booking_mode: 'koralink',
            booking_slot_id: slot.id,
            ...(ctx.pitchLocation ? { location: ctx.pitchLocation as typeof matches.$inferInsert.location } : {}),
          })
          .returning();

        await tx
          .update(pitch_slots)
          .set(withTimestamp({ is_booked: true, booked_match_id: match.id }))
          .where(eq(pitch_slots.id, slot.id));

        // Same guarded debit as the single path — the predicate lives in
        // the UPDATE so concurrent bookings can never overdraw the wallet.
        if (pitchCostSar > 0) {
          const deducted = await tx
            .update(users)
            .set({
              wallet_balance: sql`${users.wallet_balance} - ${pitchCostSar.toString()}`,
              updated_at: new Date(),
            })
            .where(
              and(
                eq(users.id, hostId),
                sql`${users.wallet_balance} >= ${pitchCostSar.toString()}`,
              ),
            )
            .returning({ wallet_balance: users.wallet_balance });

          if (deducted.length === 0) {
            // In-tx re-read sees prior weeks' debits, but the throw ROLLS THE
            // WHOLE TX BACK — the host's real balance after this failure is
            // balance minus nothing (all debits undo). Post-rollback re-read
            // for the honest figure; best-effort (row could be gone).
            const balanceAfterRollback = await this.db
              .select({ wallet_balance: users.wallet_balance })
              .from(users)
              .where(eq(users.id, hostId))
              .limit(1);

            this.logger.warn(
              `koralink_wallet_insufficient hostId=${hostId} requiredPerWeek=${pitchCostSar} weeks=${repeatWeeks} slotId=${slot.id}`,
              MatchesService.name,
            );

            throw new BadRequestException({
              message:
                `Insufficient wallet balance for ${repeatWeeks} weekly bookings. ` +
                `Required: SAR ${(pitchCostSar * repeatWeeks).toFixed(2)} (${pitchCostSar.toFixed(2)}/week × ${repeatWeeks}; week ${weekIdx + 1} failed), ` +
                `Available: SAR ${parseFloat(balanceAfterRollback[0]?.wallet_balance ?? '0').toFixed(2)}`,
              code: 'WALLET_INSUFFICIENT',
            });
          }

          await tx.insert(schema.transactions).values({
            user_id: hostId,
            type: 'DEBIT',
            amount: pitchCostSar.toString(),
            reference_type: 'PITCH_BOOKING',
            reference_id: slot.id,
            idempotency_key: `slot-booking-${slot.id}`,
            status: 'Completed',
          });
        }

        await tx.insert(schema.match_players).values({
          match_id: match.id,
          user_id: hostId,
          is_host: true,
          team: 'Home',
        });

        ids.push(match.id);
      }
      return ids;
    });

    // f. Response shape unchanged — the client navigates to the first one.
    const fullMatch = await this.findOne(createdIds[0]);

    this.logger.log(
      `recurring_matches_created count=${repeatWeeks} hostId=${hostId} totalCostSar=${(pitchCostSar * repeatWeeks).toFixed(2)}`,
      MatchesService.name,
    );

    return fullMatch;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Pitch slots — availability lookup
  // ─────────────────────────────────────────────────────────────────────────

  async getPitchSlots(pitchId: string, date: string) {
    // Past-slot filter (owner directive 2026-09-18): a pitch's bookable
    // availability must depend on the CURRENT TIME. Riyadh is the product's
    // canonical timezone (mirrors the PWA's lib/venue-hours.ts):
    //  - past days (date < today) → nothing is bookable → [];
    //  - today → drop slots whose START has passed. A match must occupy a
    //    full future slot (duration locks to the slot window), so an
    //    in-progress slot is dead too — this mirrors the createMatch
    //    slot-started guard exactly: everything listed is bookable
    //    (Abdullah's 19:00 report: "16:00–17:00 and 17:00–18:00 must not show").
    //  - future dates → unfiltered.
    // Handled in SQL so paginated/limited consumers can never resurface them.
    const todayKey = riyadhDateKey();
    const isToday = date === todayKey;
    if (date < todayKey) {
      return [];
    }

    const rows = await this.db
      .select({
        id: pitch_slots.id,
        pitch_id: pitch_slots.pitch_id,
        slot_date: pitch_slots.slot_date,
        start_time: pitch_slots.start_time,
        end_time: pitch_slots.end_time,
        is_booked: pitch_slots.is_booked,
        booked_match_id: pitch_slots.booked_match_id,
        created_at: pitch_slots.created_at,
        updated_at: pitch_slots.updated_at,
      })
      .from(pitch_slots)
      .where(
        isToday
          ? sql`${pitch_slots.pitch_id} = ${pitchId}::text
                AND ${pitch_slots.slot_date} = ${date}::date
                AND ${pitch_slots.start_time} > ${riyadhTimeNow()}::time`
          : sql`${pitch_slots.pitch_id} = ${pitchId}::text AND ${pitch_slots.slot_date} = ${date}::date`,
      )
      .orderBy(pitch_slots.start_time);

    return rows;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Match chat history (REST complement to the WebSocket gateway)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Returns recent chat messages for a match, newest last.
   * Complements the gateway's real-time `new-message` events with history
   * for initial render and offline caching.
   *
   * P1-3 (run #65): optional keyset pagination. The response stays a BARE
   * array (zero contract change for existing clients); `opts.before` is a
   * message id cursor — the window returns messages strictly OLDER than it
   * in (created_at, id) order (stable tie-break: ids are random, but the
   * order is deterministic, so pages never skip/dup). Callers probe with
   * limit+1 and treat a full page as hasMore. Uses the keyset index
   * match_messages_match_created_idx (migration 0014).
   *
   * Window fix (same P1-3 bug): the no-cursor default is now the LATEST
   * page (probed DESC, reversed to ascending for the response). The old
   * `ASC LIMIT 50` returned the EARLIEST 50 messages ever — any match with
   * 50+ messages rendered a stale window whose new messages vanished on
   * reload. The WS path keeps live traffic fresh in between.
   */
  async getMessages(
    matchId: string,
    viewerId?: string,
    opts: { before?: string; after?: string; limit?: number } = {},
  ) {
    // Access control (P0-1): chat history is members-only, mirroring the WS
    // gateway's join-lobby/send-message membership enforcement. Internal
    // callers (none today) may omit the viewer.
    if (viewerId) {
      const isMember = await this.isMatchMember(matchId, viewerId);
      if (!isMember) {
        throw new ForbiddenException(
          'You are not a member of this match.',
        );
      }
    }

    // Clamp: hard bounds keep arbitrary limit values from dumping the table.
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 100);
    const before = opts.before?.trim() || undefined;
    const after = opts.after?.trim() || undefined;

    // P2-196 (run #132): the reconnect backfill direction. `after` mirrors
    // the `before` anchor semantics exactly — unknown or cross-match cursor
    // → 404 (no silent empty page, no cross-match leak); composite keyset
    // strictly newer in (created_at, id); ASC output. Both cursors at once
    // is a client bug → clean 400 (single-direction anchor reads only).
    if (before && after) {
      throw new BadRequestException(
        'Use either before or after, not both.',
      );
    }

    const cursor = before ?? after;
    if (cursor) {
      // PR-Agent r2 (run #132): reject non-UUID-shaped cursors BEFORE the PK
      // read — same contract as the WS gateway's isUuidShape gate. Belt and
      // braces: the column is varchar(36) (no uuid cast today), but the
      // shape guard pins the 404 contract against any future column-type
      // drift and keeps forged query params out of the DB entirely.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
        throw new NotFoundException('Unknown message cursor.');
      }
      // The cursor is a PK read; validating it (existence + same-match)
      // turns a forged cursor into a clean 404 instead of a silent
      // cross-match leak or an empty page.
      const anchor = await this.db.query.match_messages.findFirst({
        where: eq(match_messages.id, cursor),
        columns: { id: true, match_id: true, created_at: true },
      });
      if (!anchor || anchor.match_id !== matchId) {
        throw new NotFoundException('Unknown message cursor.');
      }

      // Keyset comparator flips with the direction: `before` pages strictly
      // OLDER than the anchor, `after` pages strictly NEWER.
      const newerThanAnchor = after !== undefined;

      return this.db.query.match_messages.findMany({
        where: and(
          eq(match_messages.match_id, matchId),
          newerThanAnchor
            ? or(
                gt(match_messages.created_at, anchor.created_at),
                and(
                  eq(match_messages.created_at, anchor.created_at),
                  gt(match_messages.id, anchor.id),
                ),
              )
            : or(
                lt(match_messages.created_at, anchor.created_at),
                and(
                  eq(match_messages.created_at, anchor.created_at),
                  lt(match_messages.id, anchor.id),
                ),
              ),
        ),
        orderBy: (msg, { asc }) => [asc(msg.created_at), asc(msg.id)],
        limit,
        with: {
          user: {
            columns: {
              id: true,
              full_name: true,
              handle: true,
              avatar_url: true,
            },
          },
        },
      });
    }

    const messages = await this.db.query.match_messages.findMany({
      where: eq(match_messages.match_id, matchId),
      // Latest page: probe DESC then reverse to ascending (newest last) —
      // the response contract stays "chronological array" while the window
      // becomes the most recent `limit` messages (P1-3 window fix).
      orderBy: (msg, { desc }) => [desc(msg.created_at), desc(msg.id)],
      limit,
      with: {
        user: {
          columns: {
            id: true,
            full_name: true,
            handle: true,
            avatar_url: true,
          },
        },
      },
    });

    return messages.reverse();
  }

  /**
   * Advance the caller's match-chat read watermark (P2-58, run #50).
   * Members-only, mirroring the getMessages P0-1 guard. The watermark lives
   * on the roster row (per match EPISODE — a leave→rejoin starts fresh).
   * Read state has no read model to rehydrate, so the mutation contract's
   * findOne does not apply; { ok: true } is the whole surface.
   */
  async markChatRead(userId: string, matchId: string): Promise<{ ok: true }> {
    // Single atomic UPDATE … RETURNING: a zero-row result IS the membership
    // miss (no separate pre-check → no TOCTOU window between check and write).
    const updated = await this.db
      .update(match_players)
      // NOTE: no withTimestamp — match_players has no updated_at column; the
      // helper would inject one and the UPDATE would 500 (42703).
      .set({ last_read_at: new Date() })
      .where(
        and(
          eq(match_players.match_id, matchId),
          eq(match_players.user_id, userId),
        ),
      )
      .returning({ id: match_players.id });

    if (updated.length === 0) {
      throw new ForbiddenException('You are not a member of this match.');
    }

    return { ok: true };
  }

  /**
   * Persist a match chat message with membership + idempotency checks.
   * REST fallback to the WebSocket `send-message` path.
   */
  async sendMessage(
    userId: string,
    matchId: string,
    content: string,
    clientMessageId?: string,
    attachmentPath?: string,
  ) {
    const trimmed = content?.trim();
    // A photo-only message (no text) is valid — empty content only rejects
    // when there is no attachment either. The WS path shares this guard.
    if (!trimmed && !attachmentPath) {
      throw new BadRequestException('Message cannot be empty.');
    }
    // Defense-in-depth beside the DTO pin: a foreign/other-surface path can
    // never reach the INSERT even if a future caller skips validation.
    if (attachmentPath && !CHAT_PATH_RE.test(attachmentPath)) {
      throw new BadRequestException('attachmentPath must be a managed /media/chat/ path.');
    }
    // PR-Agent r1 (run #275): the path must name THIS match. A member of two
    // matches could otherwise attach match B's photo to a match A message;
    // match A members not in match B would then see a uniform 404 forever,
    // and any future purge of match B's objects would break match A history.
    if (
      attachmentPath &&
      attachmentPath.split('/')[3].toLowerCase() !== matchId.toLowerCase()
    ) {
      throw new BadRequestException('attachmentPath does not belong to this match.');
    }

    const clientMessageIdValue = clientMessageId?.trim() || null;

    // Idempotency — retried sends return the existing message, no duplicate.
    // Checked BEFORE the chat-closed guard so a terminal-race retry still
    // reconciles to the original row (P2-172 offline-queue contract) instead
    // of surfacing a 403 for a message that was accepted when sent.
    if (clientMessageIdValue) {
      const existing = await this.db.query.match_messages.findFirst({
        where: and(
          eq(match_messages.user_id, userId),
          eq(match_messages.match_id, matchId),
          eq(match_messages.client_message_id, clientMessageIdValue),
        ),
        with: {
          user: {
            columns: {
              id: true,
              full_name: true,
              handle: true,
              avatar_url: true,
            },
          },
        },
      });
      if (existing) return existing;
    }

    // P2-220 (run #146): the membership + chat-closed checks used to run as
    // independent statements beside the INSERT, so a match could flip
    // terminal between the check and the write and one message landed in a
    // just-closed chat. Everything below now shares ONE transaction with a
    // `SELECT … FOR UPDATE` on the match row — the same serialization the
    // host status transitions (complete/cancel) and the dispute-evidence
    // append already use — so the state the predicate reads is the state the
    // INSERT writes under. Also fixes a latent bug: an unknown matchId used
    // to skip the closed-chat guard and die on the FK as a 500; it now 404s.
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          status: matches.status,
          scheduled_at: matches.scheduled_at,
          duration_mins: matches.duration_mins,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .for('update');
      if (!locked) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      // Only match members may post to the lobby.
      const [membership] = await tx
        .select({ id: match_players.id })
        .from(match_players)
        .where(
          and(
            eq(match_players.match_id, matchId),
            eq(match_players.user_id, userId),
          ),
        )
        .limit(1);
      if (!membership) {
        throw new ForbiddenException('You are not a member of this match.');
      }

      // P2-111 (run #81): a terminal (or expired non-in-progress) match no
      // longer accepts lobby messages. Stable machine code → PWA localized
      // copy (P1-47 pattern). Shared predicate with the WS send-message path,
      // now evaluated against the LOCKED row.
      if (isChatClosed(locked)) {
        throw new ForbiddenException({
          message: 'This match has ended — the lobby chat is closed.',
          code: CHAT_CLOSED_ERROR_CODE,
        });
      }

      const [inserted] = await tx
        .insert(match_messages)
        .values({
          match_id: matchId,
          user_id: userId,
          content: trimmed,
          client_message_id: clientMessageIdValue,
          attachment_path: attachmentPath ?? null,
        })
        .onConflictDoNothing()
        .returning();

      // Concurrent retry won the race (unique index match_messages_client_msg_uidx
      // on (user_id, match_id, client_message_id) WHERE client_message_id IS NOT NULL):
      // return the row the winner inserted instead of raising a unique-violation 500.
      if (!inserted) {
        if (!clientMessageIdValue) {
          // Lost the unique-key race without an idempotency key — surface
          // a 409 so the caller retries the send.
          throw new ConflictException('Message send conflicted; retry.');
        }
        const existing = await this.db.query.match_messages.findFirst({
          where: and(
            eq(match_messages.user_id, userId),
            eq(match_messages.match_id, matchId),
            eq(match_messages.client_message_id, clientMessageIdValue),
          ),
          with: {
            user: {
              columns: {
                id: true,
                full_name: true,
                handle: true,
                avatar_url: true,
              },
            },
          },
        });
        if (existing) return existing;
        throw new ConflictException('Message send conflicted; retry.');
      }

      const [user] = await this.db
        .select({
          id: users.id,
          full_name: users.full_name,
          handle: users.handle,
          avatar_url: users.avatar_url,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      return { ...inserted, user };
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Status transitions (host only)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Host lifecycle timing windows — mirrored in the PWA `lib/match-timing.ts`.
   * Keep these values in sync across both codebases.
   */

  /** Host may start a match this many minutes before kick-off (no earlier). */
  private static readonly START_EARLY_WINDOW_MINUTES = 30;

  /** Host may end a match this many minutes before the scheduled end (no earlier). */
  private static readonly END_EARLY_WINDOW_MINUTES = 30;

  /**
   * Start a match: Full → InProgress. Only the host may transition.
   */
  async startMatch(userId: string, matchId: string) {
    await this.db.transaction(async (tx) => {
      const [match] = await tx
        .select({
          id: matches.id,
          host_id: matches.host_id,
          status: matches.status,
          scheduled_at: matches.scheduled_at,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      if (match.host_id !== userId) {
        throw new ForbiddenException('Only the match host can start the match.');
      }

      if (match.status !== 'Full') {
        throw new BadRequestException(
          `Cannot start a match with status "${match.status}". Match must be Full.`,
        );
      }

      // Timing gate: a match cannot be started earlier than 30 minutes before
      // kick-off. Mirrored in the PWA `lib/match-timing.ts`.
      const earliestStart =
        match.scheduled_at.getTime() -
        MatchesService.START_EARLY_WINDOW_MINUTES * 60_000;
      if (Date.now() < earliestStart) {
        throw new BadRequestException(
          `Match can only be started ${MatchesService.START_EARLY_WINDOW_MINUTES} minutes before kick-off.`,
        );
      }

      const started = await tx
        .update(matches)
        .set(withTimestamp({ status: 'InProgress' }))
        // P2-140 (belt-and-braces, run #126): status predicate in the UPDATE
        // itself. The FOR UPDATE + in-tx check above is the primary guard;
        // this makes the statement safe even if the check is ever refactored
        // away (race between check and write can never corrupt state).
        .where(
          and(eq(matches.id, matchId), eq(matches.status, 'Full')),
        )
        .returning({ id: matches.id });

      if (started.length === 0) {
        throw new ConflictException(
          'Match is no longer in a startable state (expected Full).',
        );
      }
    });

    // Return fully populated match with relations (API Contract Rule §2)
    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on startMatch: ${(err as Error).message}`);
    }
    return updatedMatch;
  }

  /**
   * Complete a match: InProgress → Completed. Only the host may transition.
   */
  async completeMatch(userId: string, matchId: string) {
    // P1-17: ex-queued players collected in-tx for the post-commit push.
    let queueUserIds: string[] = [];
    // Slice 3: host payout outcome captured in-tx, logged after commit.
    // (`as` avoids TS treating the callback assignment as unreachable.)
    let hostPayout = null as { paid: boolean; amountSar: string } | null;
    // P2-193 (run #155): host id hoisted for the post-commit payout push.
    let payoutHostId = '';
    // P2-254 (run #237): venue-review prompt guards, captured in-tx.
    let reviewPitchId = null as string | null;
    let reviewPlayerHosted = false;
    await this.db.transaction(async (tx) => {
      const [match] = await tx
        .select({
          id: matches.id,
          host_id: matches.host_id,
          status: matches.status,
          scheduled_at: matches.scheduled_at,
          duration_mins: matches.duration_mins,
          pitch_id: matches.pitch_id,
          is_player_hosted: matches.is_player_hosted,
          host_payout_state: matches.host_payout_state,
          price_per_player: matches.price_per_player,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      if (match.host_id !== userId) {
        throw new ForbiddenException('Only the match host can complete the match.');
      }

      if (match.status !== 'InProgress') {
        throw new BadRequestException(
          `Cannot complete a match with status "${match.status}". Match must be InProgress.`,
        );
      }

      // Timing gate: a match cannot be ended earlier than 30 minutes before its
      // scheduled end. Mirrored in the PWA `lib/match-timing.ts`.
      const scheduledEndMs =
        match.scheduled_at.getTime() + match.duration_mins * 60_000;
      const earliestEnd =
        scheduledEndMs - MatchesService.END_EARLY_WINDOW_MINUTES * 60_000;
      if (Date.now() < earliestEnd) {
        throw new BadRequestException(
          `Match can only be ended ${MatchesService.END_EARLY_WINDOW_MINUTES} minutes before the scheduled end.`,
        );
      }

      const completed = await tx
        .update(matches)
        .set(withTimestamp({ status: 'Completed', completed_at: new Date() }))
        // P2-140 (belt-and-braces, run #126): predicate + conflict guard, same
        // pattern as startMatch — the race loser throws before any side effect
        // (waitlist clear, payout flip) is applied.
        .where(
          and(eq(matches.id, matchId), eq(matches.status, 'InProgress')),
        )
        .returning({ id: matches.id });

      if (completed.length === 0) {
        throw new ConflictException(
          'Match is no longer completable (expected InProgress).',
        );
      }
      reviewPitchId = match.pitch_id ?? null;
      reviewPlayerHosted = match.is_player_hosted === true;

      // P1-17: a completed match can never seat its queue — clear it and
      // remember who was waiting for the post-commit notification.
      queueUserIds = (
        await tx
          .select({ user_id: schema.match_waitlist.user_id })
          .from(schema.match_waitlist)
          .where(eq(schema.match_waitlist.match_id, matchId))
      ).map((r) => r.user_id);
      if (queueUserIds.length > 0) {
        await tx
          .delete(schema.match_waitlist)
          .where(eq(schema.match_waitlist.match_id, matchId));
      }

      // Slice 3 (player-host-responsibility): the host's held payout releases
      // in the SAME tx as the status flip — exactly once, guarded by the
      // payout-state column (see releaseHostPayoutInTx).
      if (match.is_player_hosted && match.host_payout_state === 'held') {
        const margin = await this.settings.getNumber(
          'platform_margin_sar',
          PLATFORM_MARGIN_SAR,
        );
        hostPayout = await releaseHostPayoutInTx(
          tx,
          {
            matchesTable: matches,
            matchPlayersTable: match_players,
            usersTable: users,
            transactionsTable: transactions,
          },
          { id: match.id, host_id: match.host_id, price_per_player: match.price_per_player },
          margin,
        );
        payoutHostId = match.host_id;
      }
    });

    // Return fully populated match with relations (API Contract Rule §2)
    const updatedMatch = await this.findOne(matchId);

    // Slice 3: structured observability for the payout release (Pino + Sentry breadcrumb).
    if (hostPayout !== null && hostPayout.paid) {
      this.logger.log(
        `host_payout_released match=${matchId} host=${updatedMatch.host?.id ?? ''} amount_sar=${hostPayout.amountSar}`,
      );
      // P2-193 (run #155): the host's money lands with a voice — post-commit,
      // best-effort (a push failure never fails the completion).
      try {
        await this.notificationsService.sendPushToUsers([payoutHostId || updatedMatch.host?.id].filter(Boolean) as string[], {
          key: 'payout_released',
          vars: { title: updatedMatch.title, amount: hostPayout.amountSar },
          data: { type: 'payout-released', matchId },
        });
      } catch (err) {
        this.logger.error(`payout_released push failed for ${matchId}: ${(err as Error).message}`);
      }
    }
    if (queueUserIds.length > 0) {
      try {
        await this.notificationsService.sendPushToUsers(queueUserIds, {
          key: 'waitlist_closed', // P2-8: text localized per subscriber
          vars: { title: updatedMatch.title },
          data: { type: 'match-cancelled', matchId },
        });
      } catch (err) {
        this.logger.error(`waitlist_closed push failed for ${matchId}: ${(err as Error).message}`);
      }
    }

    // P2-254 (run #237): post-commit venue review invite — fire-and-forget,
    // NOT awaited (PR-Agent r2 MINOR: web-push sets no default send timeout;
    // a stalled subscription endpoint must never delay the host's completion
    // response — the commit is already durable here). The helper never
    // rejects: every await inside it is wrapped in its own try/catch.
    void this.fireVenueReviewPrompt(matchId, reviewPitchId, reviewPlayerHosted);

    try {
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on completeMatch: ${(err as Error).message}`);
    }
    return updatedMatch;
  }

  /**
   * P2-254 (run #237): post-completion venue review prompt. Guards: skip
   * player-hosted matches and matches without a pitch; fire only when ≥1
   * roster row actually paid (fee_paid_sar IS NOT NULL). NEVER throws — a
   * failure is logged + reported to Sentry and the completion stands.
   */
  private async fireVenueReviewPrompt(
    matchId: string,
    pitchId: string | null,
    isPlayerHosted: boolean,
  ): Promise<void> {
    if (isPlayerHosted || !pitchId) return;
    try {
      const [venue] = await this.db
        .select({ id: schema.venues.id, name: schema.venues.name })
        .from(pitches)
        .innerJoin(schema.venues, eq(schema.venues.id, pitches.venue_id))
        .where(eq(pitches.id, pitchId))
        .limit(1);
      if (!venue) return;

      const [paid] = await this.db
        .select({ id: match_players.id })
        .from(match_players)
        .where(and(eq(match_players.match_id, matchId), isNotNull(match_players.fee_paid_sar)))
        .limit(1);
      if (!paid) return;

      await this.notificationsService.sendReviewPromptNotification(matchId, venue.id, venue.name);
    } catch (err) {
      this.logger.error(`venue_review_prompt failed for ${matchId}: ${(err as Error).message}`);
      Sentry.captureException(err, { extra: { matchId, pitchId, op: 'venue_review_prompt' } });
    }
  }

  /**
   * Cancel a match: Open | Full → Cancelled. Only the host may transition.
   * In koralink mode, releases the booked slot and refunds the pitch cost.
   */
  async cancelMatch(userId: string, matchId: string) {
    let refundedSar = 0;
    // Run #225 (D-20261115-04): pitch cost forfeited to the venue on a late
    // (<12h before kick-off, not yet started) host cancel — never credited.
    let forfeitedSar = 0;
    // P1-17: ex-queued players collected in-tx for the post-commit push.
    let queueUserIds: string[] = [];
    // P2-193 (run #155): refunded payers collected in-tx for the post-commit
    // refund pushes (money events get a voice — see push-text.ts refund_credited).
    // P2-262 (run #229): const — collected via push, never reassigned (lint).
    const refundRecipients: Array<{ userId: string; amountSar: string }> = [];
    await this.db.transaction(async (tx) => {
      // FOR UPDATE row lock — serializes against rescheduleMatch, which moves
      // booking_slot_id between this read and the release below. Without the
      // lock, a committed reschedule in between leaves cancel holding a STALE
      // slot id: the (now-freed) old slot fails the is_booked check and the
      // host's refund is silently skipped while the match still cancels.
      const [match] = await tx.execute(sql`
        SELECT id, host_id, status, booking_mode, booking_slot_id,
               pitch_cost_sar, price_per_player, max_players,
               is_player_hosted, host_payout_state, scheduled_at
        FROM matches
        WHERE id = ${matchId}::text
        FOR UPDATE
      `).then((r: unknown) => (r as { rows?: unknown[] }).rows ?? r) as Array<{
        id: string; host_id: string; status: string;
        booking_mode: string; booking_slot_id: string | null;
        pitch_cost_sar: string | null; price_per_player: string; max_players: number;
        is_player_hosted: boolean; host_payout_state: string;
        scheduled_at: Date | string | null;
      }>;

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      if (match.host_id !== userId) {
        throw new ForbiddenException('Only the match host can cancel the match.');
      }

      // Emergency cancel: a host may cancel an InProgress match (the PWA shows
      // the EmergencyCancelSheet and opens a support ticket for refunds).
      if (
        match.status !== 'Open' &&
        match.status !== 'Full' &&
        match.status !== 'InProgress'
      ) {
        throw new BadRequestException(
          `Cannot cancel a match with status "${match.status}". Match must be Open, Full, or InProgress.`,
        );
      }

      const cancelled = await tx
        .update(matches)
        .set(withTimestamp({ status: 'Cancelled' }))
        // P2-140 (belt-and-braces, run #126): predicate + conflict guard, same
        // pattern as start/complete — a cancel losing a concurrent transition
        // throws before any side effect (waitlist clear, refund sweep, payout
        // flip) is applied.
        .where(
          and(
            eq(matches.id, matchId),
            inArray(matches.status, ['Open', 'Full', 'InProgress']),
          ),
        )
        .returning({ id: matches.id });

      if (cancelled.length === 0) {
        throw new ConflictException(
          'Match is no longer cancellable (expected Open, Full, or InProgress).',
        );
      }

      // P1-17: a cancelled match can never seat its queue — clear it and
      // notify the waiters after commit.
      queueUserIds = (
        await tx
          .select({ user_id: schema.match_waitlist.user_id })
          .from(schema.match_waitlist)
          .where(eq(schema.match_waitlist.match_id, matchId))
      ).map((r) => r.user_id);
      if (queueUserIds.length > 0) {
        await tx
          .delete(schema.match_waitlist)
          .where(eq(schema.match_waitlist.match_id, matchId));
      }

      // Slice 3 (player-host-responsibility): a cancelled match must never pay
      // out. Guarded flip held → cancelled (idempotent; no-op when not held).
      if (match.is_player_hosted && match.host_payout_state === 'held') {
        const flip = await tx
          .update(matches)
          .set(withTimestamp({ host_payout_state: 'cancelled' }))
          .where(
            and(
              eq(matches.id, matchId),
              eq(matches.host_payout_state, 'held'),
            ),
          );
        // Run #229 (Reviewer A residual + Claude tier-B round): the flip is
        // safe-by-WHERE — and this tx already holds the match row's FOR UPDATE
        // lock, so a concurrent release would normally have blocked behind us;
        // the 0-affected read is defence-in-depth for exotic interleavings,
        // not the expected path. If it ever fires, money already moved on the
        // winner's side (host paid while this cancel proceeds) — alert-grade:
        // error-level Pino + Sentry, not a routine warn.
        const affected =
          (flip as unknown as { rowCount?: number; count?: number }).rowCount ??
          (flip as unknown as { count?: number }).count ??
          1; // optimistic default: tests + drivers that don't report it
        if (affected === 0) {
          this.logger.error(
            `host_payout_hold_lost_race match=${matchId} — hold already flipped by a concurrent release; cancel proceeds, payout stayed with the winner.`,
          );
          Sentry.captureException(
            new Error(
              `host_payout_hold_lost_race: concurrent release won the payout hold on match ${matchId} during cancelMatch`,
            ),
            { tags: { scope: 'api-money', event: 'host_payout_hold_lost_race' } },
          );
        }
      }

      // Slice 4 (player-host-responsibility): refund EVERY current-roster
      // payer 100% — cancellation is never the joiner's fault. Per-episode
      // keys; snapshots cleared after paying out (rows preserved for audit).
      // Forfeited fees were credited to the host at leave-time and are NOT
      // touched here (ToS-stated anti-abuse rule).
      const payers = await tx
        .select({
          id: schema.match_players.id,
          user_id: schema.match_players.user_id,
          fee_paid_sar: schema.match_players.fee_paid_sar,
        })
        .from(schema.match_players)
        .where(
          and(
            eq(schema.match_players.match_id, matchId),
            sql`${schema.match_players.fee_paid_sar} IS NOT NULL`,
          ),
        );
      for (const p of payers) {
        const amt = p.fee_paid_sar ? parseFloat(p.fee_paid_sar) : 0;
        if (amt > 0) {
          await creditWalletTx(
            tx,
            p.user_id,
            amt,
            `refund-join-${p.id}`,
            'REFUND',
            matchId,
          );
          refundRecipients.push({ userId: p.user_id, amountSar: amt.toFixed(2) });
        }
      }
      if (payers.length > 0) {
        await tx
          .update(schema.match_players)
          .set({ fee_paid_sar: null })
          .where(
            and(
              eq(schema.match_players.match_id, matchId),
              sql`${schema.match_players.fee_paid_sar} IS NOT NULL`,
            ),
          );
      }

      // Release slot + refund (koralink mode)
      if (match.booking_mode === 'koralink' && match.booking_slot_id) {
        const [slot] = await tx
          .select({ id: pitch_slots.id, is_booked: pitch_slots.is_booked })
          .from(pitch_slots)
          .where(eq(pitch_slots.id, match.booking_slot_id))
          .limit(1);

        if (slot && slot.is_booked) {
          await tx
            .update(pitch_slots)
            .set(withTimestamp({ is_booked: false, booked_match_id: null }))
            .where(eq(pitch_slots.id, match.booking_slot_id));

          // Refund the exact pitch cost the host was debited at create.
          // Never derive this from price_per_player — that embeds the
          // platform margin and would over-refund the host.
          // P2-244b (run #161): the hand-rolled balance UPDATE + ledger
          // INSERT moved onto creditWalletTx — the replay pre-check,
          // user-existence guard and 23505→409 mapping now protect this
          // manual refund exactly like the auto-cancel twin (P2-244) and
          // every other credit path.
          const refundSar = moneyToNumber(match.pitch_cost_sar);
          // Emergency exemption (tier-C review): an InProgress match keeps the
          // full refund; an Open/Full match at/after kick-off does NOT —
          // isLateHostCancel is true past the start, so waiting out the 12h
          // window cannot dodge the forfeit.
          const emergencyInProgress = match.status === 'InProgress';
          if (
            refundSar > 0 &&
            !emergencyInProgress &&
            isLateHostCancel(match.scheduled_at, Date.now())
          ) {
            // D-20261115-04: forfeit to the venue — stamp the match row
            // (settlement-revenue.ts counts it like a completed booking) and
            // credit the host nothing. Slot stays released; joiners whole.
            forfeitedSar = refundSar;
            await tx
              .update(matches)
              .set(withTimestamp({ pitch_forfeited_sar: match.pitch_cost_sar }))
              .where(eq(matches.id, matchId));
          } else if (refundSar > 0) {
            await creditWalletTx(
              tx,
              userId,
              refundSar,
              `refund-${matchId}`,
              'REFUND',
              matchId,
            );
            refundedSar = refundSar;
          }
        }
      }
    });

    // Return fully populated match with relations (API Contract Rule §2)
    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on cancelMatch: ${(err as Error).message}`);
    }
    this.logger.log(
      `match_cancelled matchId=${matchId} refundSar=${refundedSar} forfeitedSar=${forfeitedSar}`,
      MatchesService.name,
    );

    // P1-17: tell ex-queued players the match was cancelled (localized).
    if (queueUserIds.length > 0) {
      try {
        await this.notificationsService.sendPushToUsers(queueUserIds, {
          key: 'waitlist_closed', // P2-8: text localized per subscriber
          vars: { title: updatedMatch.title },
          data: { type: 'match-cancelled', matchId },
        });
      } catch (err) {
        this.logger.error(`waitlist_closed push failed for ${matchId}: ${(err as Error).message}`);
      }
    }

    // P2-193 (run #155): the money gets a voice — every refunded payer learns
    // HOW MUCH came back, post-commit, best-effort (never fails the cancel).
    for (const r of refundRecipients) {
      try {
        await this.notificationsService.sendPushToUsers([r.userId], {
          key: 'refund_credited',
          vars: { title: updatedMatch.title, amount: r.amountSar },
          data: { type: 'refund-credited', matchId },
        });
      } catch (err) {
        this.logger.error(`refund_credited push failed for ${matchId}/${r.userId}: ${(err as Error).message}`);
      }
    }
    // Host's pitch-cost refund (koralink bookings) — same voice, same rules.
    if (refundedSar > 0) {
      try {
        await this.notificationsService.sendPushToUsers([userId], {
          key: 'refund_credited',
          vars: { title: updatedMatch.title, amount: refundedSar.toFixed(2) },
          data: { type: 'refund-credited', matchId },
        });
      } catch (err) {
        this.logger.error(`refund_credited (pitch) push failed for ${matchId}: ${(err as Error).message}`);
      }
    }
    // Run #225 (D-20261115-04): late-cancel forfeit — tell the host why no
    // refund arrived (replaces refund_credited; never both).
    if (forfeitedSar > 0) {
      try {
        await this.notificationsService.sendPushToUsers([userId], {
          key: 'pitch_forfeit',
          vars: { title: updatedMatch.title, amount: forfeitedSar.toFixed(2) },
          data: { type: 'pitch-forfeit', matchId },
        });
      } catch (err) {
        this.logger.error(`pitch_forfeit push failed for ${matchId}: ${(err as Error).message}`);
      }
    }

    // Partner email lane (run #165, P2-214 expansion): tell the VENUE OWNER a
    // match at their venue was cancelled (staff/pitch planning depends on it;
    // players already get pushes above). One scoped SQL for owner+venue name —
    // findOne's venue relation deliberately omits owner_id. Best-effort
    // fire-and-forget: any failure here NEVER fails the cancel (reportFanOut
    // pattern; the owner email rides the existing match_cancelled_admin
    // template whose audience is exactly "this match's session was dropped").
    if (this.mailer && updatedMatch.pitch?.id) {
      try {
        const [venueOwner] = (await this.db.execute(sql`
          SELECT v.owner_id,
                 v.name AS venue_name
          FROM pitches p
          INNER JOIN venues v ON v.id = p.venue_id
          WHERE p.id = ${updatedMatch.pitch.id}::text
        `)) as unknown as Array<{ owner_id: string; venue_name: string | null }>;
        if (venueOwner?.owner_id && venueOwner.owner_id !== userId) {
          this.mailer
            .sendToUsers([venueOwner.owner_id], 'match_cancelled_admin', { title: updatedMatch.title }, {
              matchId,
              matchTitle: updatedMatch.title,
              when: riyadhLocal(new Date(updatedMatch.scheduled_at)),
              where: venueOwner.venue_name ?? undefined,
            })
            .catch((err: unknown) =>
              reportFanOutError('matches.venue-cancel-email', err),
            );
        }
      } catch (err) {
        reportFanOutError('matches.venue-cancel-resolve', err);
      }
    }

    return updatedMatch;
  }

  /**
   * Reschedule a koralink match: move it to a different FREE slot on the SAME
   * pitch (roster, chat and title preserved — the cancel+recreate path loses
   * all three). Host only, pre-match only (Open/Full).
   *
   * One transaction: lock old+new slots FOR UPDATE, release old + refund the
   * host exactly the persisted `pitch_cost_sar`, book new + charge the new
   * slot's cost (net delta applied to the wallet with a balance-floor check),
   * update scheduled_at/duration_mins/price_per_player with the SAME server-
   * authoritative derivation createMatch uses (so the scheduler's ticks and
   * the pricing tests keep holding). findOne OUTSIDE tx (contract §2).
   */
  async rescheduleMatch(userId: string, matchId: string, dto: UpdateMatchScheduleDto) {
    let walletDeltaSar = 0;
    // Per-attempt ledger keys. The slot-state check + match-row FOR UPDATE
    // lock already serialize concurrent attempts (a loser sees the match on
    // its target slot and 400s BEFORE any money moves), so keys must NOT be
    // deterministic per (match, slot): a host legally moving A→B→A would
    // otherwise hit the transactions unique constraint on the second visit.
    // UUID suffix — collision-free even in the same millisecond (reviewer).
    const attemptId = randomUUID();
    // Hoisted from the tx closure so the post-commit return can reference
    // them (closure-scoped lets would fall out of scope).
    let oldSlotId: string | null = null;
    let newSlotId = dto.booking_slot_id;

    await this.db.transaction(async (tx) => {
      // ── 0. Lock the match row + authorize ────────────────────────────
      const [match] = await tx.execute(sql`
        SELECT id, host_id, status, booking_mode, booking_slot_id,
               pitch_id, pitch_cost_sar, price_per_player, max_players
        FROM matches
        WHERE id = ${matchId}::text
        FOR UPDATE
      `).then((r: unknown) => (r as { rows?: unknown[] }).rows ?? r) as Array<{
        id: string; host_id: string; status: string;
        booking_mode: string; booking_slot_id: string | null;
        pitch_id: string; pitch_cost_sar: string | null;
        price_per_player: string; max_players: number;
      }>;

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }
      if (match.host_id !== userId) {
        throw new ForbiddenException('Only the match host can reschedule the match.');
      }
      if (match.booking_mode !== 'koralink' || !match.booking_slot_id) {
        throw new BadRequestException(
          'Only koralink-booked matches (with a pitch slot) can be rescheduled.',
        );
      }
      if (match.status !== 'Open' && match.status !== 'Full') {
        throw new BadRequestException(
          `Cannot reschedule a match with status "${match.status}". Match must be Open or Full.`,
        );
      }
      if (dto.booking_slot_id === match.booking_slot_id) {
        throw new BadRequestException({
          message: 'The match is already booked on that slot.',
          code: 'SLOT_TAKEN',
        });
      }

      // ── 1. Lock BOTH slots FOR UPDATE (old + new, ordered by id — no
      //      lock-order deadlocks between concurrent reschedules) ────────
      const slotRows = await tx.execute(sql`
        SELECT id, pitch_id, slot_date, start_time, end_time, is_booked
        FROM pitch_slots
        WHERE id IN (${match.booking_slot_id}::text, ${dto.booking_slot_id}::text)
        ORDER BY id
        FOR UPDATE
      `).then((r: unknown) => (r as { rows?: unknown[] }).rows ?? r) as Array<{
        id: string; pitch_id: string; slot_date: string;
        start_time: string; end_time: string; is_booked: boolean;
      }>;

      const oldSlot = slotRows.find((s) => s.id === match.booking_slot_id);
      const newSlot = slotRows.find((s) => s.id === dto.booking_slot_id);

      if (!oldSlot) {
        throw new NotFoundException(`Slot ${match.booking_slot_id} not found.`);
      }
      if (!newSlot) {
        throw new NotFoundException(`Slot ${dto.booking_slot_id} not found.`);
      }
      oldSlotId = oldSlot.id;
      newSlotId = newSlot.id;
      if (newSlot.pitch_id !== match.pitch_id) {
        throw new BadRequestException('Slots can only be swapped within the same pitch.');
      }
      if (newSlot.is_booked) {
        throw new ConflictException({
          message: 'This slot has already been booked by another host',
          code: 'SLOT_TAKEN',
        });
      }

      // ── 2. Derive the new schedule exactly like createMatch does ──────
      // slot_date = YYYY-MM-DD (Riyadh-local), start/end = HH:MM(:SS). The
      // same local wall clock → UTC mapping the PWA uses at create time
      // (Riyadh is UTC+3, DST-free → fixed offset is exact).
      const newScheduledAt = new Date(`${newSlot.slot_date}T${newSlot.start_time.slice(0, 5)}:00+03:00`);
      const toMins = (t: string) => {
        const [h, m] = t.split(':').map(Number);
        return h * 60 + m;
      };
      const newDuration = toMins(newSlot.end_time) - toMins(newSlot.start_time);
      if (newDuration <= 0) {
        throw new BadRequestException('Slot window is invalid (end must be after start).');
      }

      // Cross-day reschedule (run #21): the picker now reaches ANY day, so a
      // past slot must be rejected BEFORE any money moves — landing the match
      // on a past instant would let the */5m auto-complete scheduler finish it
      // immediately. Riyadh is UTC+3 (DST-free) → the same +03:00 wall-clock
      // mapping createMatch uses is exact.
      if (newScheduledAt.getTime() <= Date.now()) {
        throw new BadRequestException('Cannot reschedule the match to a slot in the past.');
      }

      // P2-37 (run #21): defense-in-depth — max_players is DTO-floored ≥2 at
      // create (create-match.dto.ts @Min(2)), but a drifted/legacy row with
      // max_players < 2 would make the per-player pricing divide by zero and
      // persist Infinity/NaN. Guard sits BEFORE money moves (like duration/
      // past-slot guards) so nothing is refunded/charged on a broken row.
      if (match.max_players < 2) {
        throw new BadRequestException('Cannot price a match with fewer than 2 players.');
      }

      // ── 3. Money: refund old cost, charge new cost, net the wallet ────
      // P2-168 (run #115): exact-cents derivation — the hourly rate is
      // normalized to an exact 2dp string and the math runs on integer
      // cents (see pitchCostFromHourlyRate). No float passes between the
      // rate read and the persisted cost.
      const oldCost = moneyToNumber(match.pitch_cost_sar);
      const [pitch] = await tx
        .select({ hourly_rate: pitches.hourly_rate })
        .from(pitches)
        .where(eq(pitches.id, match.pitch_id))
        .limit(1);
      if (!pitch) {
        throw new NotFoundException(`Pitch ${match.pitch_id} not found.`);
      }
      const newCost = pitchCostFromHourlyRate(pitch.hourly_rate, newDuration);

      walletDeltaSar = round2(newCost - oldCost);

      // Release old slot + refund the host the exact debited amount.
      // Guarded: a null/zero pitch_cost_sar (legacy rows) must not produce a
      // zero-amount CREDIT row (post-cycle review, run #20).
      await tx
        .update(pitch_slots)
        .set(withTimestamp({ is_booked: false, booked_match_id: null }))
        .where(eq(pitch_slots.id, oldSlot.id));

      if (oldCost > 0) {
        await tx.insert(transactions).values({
          user_id: userId,
          type: 'CREDIT',
          amount: oldCost.toString(),
          reference_type: 'REFUND',
          reference_id: matchId,
          idempotency_key: `reschedule-refund-${matchId}-${newSlot.id}-${attemptId}`,
          status: 'Completed',
        }).onConflictDoNothing();
      }

      // Book new slot + charge the new cost.
      await tx
        .update(pitch_slots)
        .set(withTimestamp({ is_booked: true, booked_match_id: matchId }))
        .where(eq(pitch_slots.id, newSlot.id));

      await tx.insert(transactions).values({
        user_id: userId,
        type: 'DEBIT',
        amount: newCost.toString(),
        reference_type: 'PITCH_BOOKING',
        reference_id: matchId,
        idempotency_key: `reschedule-charge-${matchId}-${newSlot.id}-${attemptId}`,
        status: 'Completed',
      }).onConflictDoNothing();

      // Net wallet movement with a balance floor (a reschedule may cost MORE
      // if the new slot is longer / pricier — the host must cover it).
      //
      // Run #105 (Reviewer A IMPORTANT, P2-41 fix class): the floor is
      // enforced INSIDE the UPDATE (`wallet_balance >= delta` predicate) so
      // the database arbitrates concurrent debits on the same host — the old
      // shape read the balance unlocked (check-then-act), letting a race
      // drive the balance negative. The users row is also read .for('update')
      // first, serializing the floor read against concurrent debits and
      // matching the join/leave/remove lock discipline (reschedule holds the
      // match + slot locks BEFORE the users lock; cancelMatch takes the same
      // match lock before its users touch — no new lock cycle).
      if (walletDeltaSar !== 0) {
        const [wallet] = await tx
          .select({ wallet_balance: users.wallet_balance })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1)
          .for('update');

        // P2-168 (run #115): floor comparison + error amounts on exact
        // integer cents (moneyToNumber/centsFromMoneyString) — the required
        // figure can never drift a fils from the value the guarded UPDATE
        // actually enforces.
        if (
          walletDeltaSar > 0 &&
          (!wallet ||
            centsFromMoneyString(wallet.wallet_balance) <
              centsFromMoneyString(walletDeltaSar))
        ) {
          throw new BadRequestException({
            message: `Insufficient wallet balance for the reschedule. Required: SAR ${centsToMoneyString(centsFromMoneyString(walletDeltaSar))}, Available: SAR ${centsToMoneyString(centsFromMoneyString(wallet?.wallet_balance))}`,
            code: 'WALLET_INSUFFICIENT',
          });
        }

        // Guarded increment when charging (delta > 0): zero rows updated =
        // a concurrent debit drained the balance between the lock read and
        // this statement (possible only via another tx that didn't wait on
        // our lock — i.e. never under READ COMMITTED with the row lock held,
        // kept as defense-in-depth per the P2-41 pattern). Re-read for the
        // error message, warn, and roll the whole reschedule back.
        const floorPredicate =
          walletDeltaSar > 0
            ? and(
                eq(users.id, userId),
                sql`${users.wallet_balance} >= ${walletDeltaSar.toString()}`,
              )
            : eq(users.id, userId);

        const updated = await tx
          .update(users)
          .set({
            wallet_balance: sql`${users.wallet_balance} + ${walletDeltaSar.toString()}`,
            updated_at: new Date(),
          })
          .where(floorPredicate)
          .returning({ wallet_balance: users.wallet_balance });

        if (updated.length === 0) {
          const [user] = await tx
            .select({ wallet_balance: users.wallet_balance })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1);

          this.logger.warn(
            `reschedule_wallet_insufficient hostId=${userId} required=${walletDeltaSar} matchId=${matchId}`,
            MatchesService.name,
          );

          throw new BadRequestException({
            message: `Insufficient wallet balance for the reschedule. Required: SAR ${centsToMoneyString(centsFromMoneyString(walletDeltaSar))}, Available: SAR ${centsToMoneyString(centsFromMoneyString(user?.wallet_balance))}`,
            code: 'WALLET_INSUFFICIENT',
          });
        }
      }

      // ── 4. Update the match row (server-authoritative pricing mirror) ──
      // D-20261204-03: the margin must come from app_settings
      // (`platform_margin_sar`) like every other pricing path — the raw
      // constant here ignored an admin-set margin and would re-price the
      // match differently than create/complete do.
      let marginSar = PLATFORM_MARGIN_SAR;
      try {
        marginSar = await this.settings.getNumber('platform_margin_sar', PLATFORM_MARGIN_SAR);
      } catch (err) {
        this.logger.warn(
          `platform_margin_sar read failed on reschedule; using default ${PLATFORM_MARGIN_SAR}: ${(err as Error).message}`,
        );
      }
      const newMax = match.max_players;
      const newPricePerPlayer = round2(newCost / (newMax - 1) + marginSar);

      await tx
        .update(matches)
        .set(
          withTimestamp({
            scheduled_at: newScheduledAt,
            duration_mins: newDuration,
            pitch_cost_sar: newCost.toString(),
            price_per_player: newPricePerPlayer.toString(),
            booking_slot_id: newSlot.id,
          }),
        )
        .where(eq(matches.id, matchId));
    });

    // ── 5. Post-commit: populated response + fan-out (best-effort) ──────
    const updatedMatch = await this.findOne(matchId);

    try {
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on rescheduleMatch: ${(err as Error).message}`);
    }

    // Roster notification — recipients are the players (the actor is the
    // host), so excludeActor=true; the host already knows he moved it.
    try {
      const rosterIds = (updatedMatch.players ?? [])
        .map((p) => p.user.id)
        .filter((pid) => pid !== userId);

      await this.activitiesService.record({
        actorId: userId,
        verb: 'match_rescheduled',
        matchId,
        recipients: rosterIds,
        excludeActor: true,
      });
      await this.notificationsService.sendPushToUsers(rosterIds, {
        key: 'match_rescheduled', // P2-8: text localized per subscriber
        vars: { title: updatedMatch.title },
        data: { type: 'match-rescheduled', matchId },
      });
    } catch (err) {
      this.logger.error(`rescheduleMatch notification failed for ${matchId}: ${(err as Error).message}`);
    }

    this.logger.log(
      `match_rescheduled matchId=${matchId} newSlot=${dto.booking_slot_id} walletDeltaSar=${walletDeltaSar}`,
      MatchesService.name,
    );

    return { ...updatedMatch, reschedule: { old_slot_id: oldSlotId, new_slot_id: newSlotId, wallet_delta_sar: walletDeltaSar } };
  }

  /**
   * Mark a player as no-show (or unmark). Host only.
   */
  async markNoShow(hostId: string, matchId: string, targetUserId: string, noShow: boolean) {
    const graceMins = await this.settings.getNumber('grace_period_mins', 0);
    // A host can never be a no-show in his own match — the roster row is his
    // attendance record, not a target. Reject early, before any side effects.
    if (targetUserId === hostId) {
      throw new BadRequestException('You cannot mark yourself as a no-show.');
    }
    let wasFlagged = false; // player's no_show state BEFORE this call
    // Run #225 (D-20261113-10): money event for the post-commit log line.
    type NoShowFeeEvent = { mpId: string; amountSar: number; kind: 'charged' | 'reversed' };
    let noShowFeeEvent = null as NoShowFeeEvent | null;
    await this.db.transaction(async (tx) => {
      const [match] = await tx
        .select({
          id: matches.id,
          host_id: matches.host_id,
          status: matches.status,
          scheduled_at: matches.scheduled_at,
          price_per_player: matches.price_per_player,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        // P2-118: lock the match row so a concurrent status flip
        // (completeMatch / cancel) can't interleave with the attendance write.
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      if (match.host_id !== hostId) {
        throw new ForbiddenException('Only the match host can mark no-shows.');
      }

      // Attendance is only meaningful once a match is underway or finished.
      if (match.status !== 'InProgress' && match.status !== 'Completed') {
        throw new BadRequestException(
          `Attendance can only be marked for an in-progress or completed match (current: "${match.status}").`,
        );
      }

      // Respect the no-show grace window from Settings — hosts can't mark a
      // player no-show before the scheduled start plus the grace period.
      if (graceMins > 0) {
        const deadline = new Date(match.scheduled_at.getTime() + graceMins * 60_000);
        if (Date.now() < deadline.getTime()) {
          throw new BadRequestException(
            `Attendance can only be marked ${graceMins} minutes after the scheduled start time.`,
          );
        }
      }

      const [player] = await tx
        .select({
          id: schema.match_players.id,
          no_show: schema.match_players.no_show,
          fee_paid_sar: schema.match_players.fee_paid_sar,
        })
        .from(schema.match_players)
        .where(
          and(
            eq(schema.match_players.match_id, matchId),
            eq(schema.match_players.user_id, targetUserId),
          ),
        )
        .limit(1);

      if (!player) {
        throw new NotFoundException('Player is not in the match roster.');
      }

      wasFlagged = player.no_show;

      await tx
        .update(schema.match_players)
        .set({ no_show: noShow })
        .where(eq(schema.match_players.id, player.id));

      // Keep the user's running no-show count in sync (admin dashboard +
      // reputation). Only adjust when the flag actually flips so repeated
      // host actions stay idempotent.
      if (player.no_show !== noShow) {
        // Run #225 (D-20261113-10, tier-C review fix): the karma penalty is
        // clamped by the floor at mark time, so the un-mark must reverse the
        // amount ACTUALLY applied — stored per roster episode in
        // no_show_karma_applied (NULL = legacy row marked pre-column, fall
        // back to the constant). Without this, players at the 0 floor lose
        // nothing on mark but GAIN +5 on un-mark.
        let karmaApplied = NO_SHOW_KARMA_PENALTY;
        if (noShow) {
          const [karmaRow] = await tx
            .select({ karma_score: schema.users.karma_score })
            .from(schema.users)
            .where(eq(schema.users.id, targetUserId))
            .limit(1);
          const current = karmaRow ? karmaRow.karma_score : 0;
          karmaApplied = Math.min(NO_SHOW_KARMA_PENALTY, current);
          await tx
            .update(schema.match_players)
            .set({ no_show_karma_applied: karmaApplied })
            .where(eq(schema.match_players.id, player.id));
        } else {
          const [appliedRow] = await tx
            .select({ applied: schema.match_players.no_show_karma_applied })
            .from(schema.match_players)
            .where(eq(schema.match_players.id, player.id))
            .limit(1);
          // PR-Agent r2 (run #225): NULL = the row was marked BEFORE this
          // feature existed — no karma was ever deducted (pre-PR marks touched
          // no_show_count only), so a legacy un-mark restores 0, not the
          // constant. Phantom +5 grants stay impossible.
          karmaApplied = appliedRow?.applied ?? 0;
        }
        await tx
          .update(schema.users)
          .set(
            withTimestamp({
              no_show_count: noShow
                ? sql`${schema.users.no_show_count} + 1`
                : sql`GREATEST(${schema.users.no_show_count} - 1, 0)`,
              // Karma: subtract exactly what the mark took (floored), restore
              // exactly that on un-mark (capped at 100). Symmetric by
              // construction now.
              karma_score: noShow
                ? sql`GREATEST(${schema.users.karma_score} - ${karmaApplied}, 0)`
                : sql`LEAST(${schema.users.karma_score} + ${karmaApplied}, 100)`,
            }),
          )
          .where(eq(schema.users.id, targetUserId));

        // PR-Agent r4 (run #225): an un-marked roster row must carry NULL —
        // the schema contract is "NULL = no standing mark" (also what legacy
        // pre-column rows look like), so clear the stamp AFTER the restore
        // read above consumed it.
        if (!noShow) {
          await tx
            .update(schema.match_players)
            .set({ no_show_karma_applied: null })
            .where(eq(schema.match_players.id, player.id));
        }

        // Run #225 (D-20261113-10): no-show fee on a PAID seat. Same tx as
        // the flag write — an unaffordable fee (chargeMatchFeeTx 400) rolls
        // the whole mark back, so nothing half-applies.
        // PR-Agent r2 (run #225): the fee key is per CHARGE INSTANCE, not per
        // episode — a legal un-mark reverses the fee, so a re-mark must be
        // able to charge again (a single episode key would make the re-mark a
        // free replay while karma still applies). All keys of this roster
        // episode share the prefix `noshow-fee:<mpId>:` with suffixes
        // `<n>` (fee instance n) and `r<n>` (its reversal), so one LIKE
        // fetches the family and instance pairing is parseable. Sequential
        // retries replay on the same instance key; concurrent marks collide
        // on the UNIQUE key → 409 → the client retry replays. (mpId is a
        // UUID — no LIKE wildcards in it.)
        const feePrefix = `noshow-fee:${player.id}:`;
        const feeRows = await tx
          .select({ key: transactions.idempotency_key, amount: transactions.amount })
          .from(transactions)
          .where(
            and(
              eq(transactions.user_id, targetUserId),
              sql`${transactions.idempotency_key} LIKE ${`${feePrefix}%`}`,
            ),
          );
        const feeInstances = new Set<number>();
        const reversedInstances = new Set<number>();
        for (const r of feeRows) {
          const suffix = r.key.slice(feePrefix.length);
          if (/^r\d+$/.test(suffix)) {
            reversedInstances.add(Number.parseInt(suffix.slice(1), 10));
          } else if (/^\d+$/.test(suffix)) {
            feeInstances.add(Number.parseInt(suffix, 10));
          }
        }
        if (noShow) {
          // PR-Agent r1 (run #225): charge the player's OWN paid share
          // snapshot (fee_paid_sar) — never the match's current
          // price_per_player, which can drift after a reschedule and
          // overcharge vs what the seat actually cost. This branch only runs
          // when fee_paid_sar > 0, so the snapshot is always the basis.
          const fee = moneyToNumber(player.fee_paid_sar);
          if (fee > 0) {
            const instance = feeInstances.size + 1;
            const charged = await chargeMatchFeeTx(
              tx,
              targetUserId,
              matchId,
              fee,
              `${feePrefix}${instance}`,
            );
            if (charged !== 'REPLAYED') {
              noShowFeeEvent = { mpId: player.id, amountSar: fee, kind: 'charged' };
            }
          }
        } else {
          // Reverse the LATEST standing fee instance (one without its
          // reversal row). An already-reversed instance is skipped, so a
          // second un-mark never claims money that did not move (PR-Agent r3).
          const standing = [...feeInstances]
            .filter((n) => !reversedInstances.has(n))
            .sort((a, b) => b - a)[0];
          if (standing !== undefined) {
            const feeRow = feeRows.find(
              (r) => r.key === `${feePrefix}${standing}`,
            );
            const reversal = feeRow ? moneyToNumber(feeRow.amount) : 0;
            if (reversal > 0) {
              await creditWalletTx(
                tx,
                targetUserId,
                reversal,
                `${feePrefix}r${standing}`,
                'REFUND',
                matchId,
              );
              noShowFeeEvent = { mpId: player.id, amountSar: reversal, kind: 'reversed' };
            }
          }
        }

        if (noShow) {
          // The mark itself auto-opens a dispute so it lands in the admin
          // review queue immediately — the player attaches their appeal to
          // it afterwards. Without this, marks silently pile up with no
          // operator visibility.
          const [existingOpen] = await tx
            .select({ id: disputes.id })
            .from(disputes)
            .where(
              and(
                eq(disputes.match_id, matchId),
                eq(disputes.reporter_id, targetUserId),
                eq(disputes.type, 'no_show'),
                inArray(disputes.status, ['opened', 'under_review']),
              ),
            )
            .limit(1);

          if (!existingOpen) {
            await tx.insert(disputes).values({
              match_id: matchId,
              reporter_id: targetUserId,
              respondent_id: match.host_id,
              type: 'no_show',
              status: 'opened',
              evidence: [
                {
                  action: 'marked_no_show',
                  by: match.host_id,
                  at: new Date().toISOString(),
                },
              ],
            });
          }
        } else {
          // Host cleared the mark — close the auto-opened dispute so the
          // admin queue never shows stale entries. Only 'opened' rows close
          // (P1-21): a dispute already taken by an admin ('under_review') is
          // an in-flight human review and must not be silently rejected just
          // because the host backed out.
          await tx
            .update(disputes)
            .set(
              withTimestamp({
                status: 'rejected',
                decision: 'Host cleared the no-show mark.',
              }),
            )
            .where(
              and(
                eq(disputes.match_id, matchId),
                eq(disputes.reporter_id, targetUserId),
                eq(disputes.type, 'no_show'),
                eq(disputes.status, 'opened'),
              ),
            );
        }
      }
    });

    const feeEvent: NoShowFeeEvent | null = noShowFeeEvent;
    if (feeEvent) {
      this.logger.log(
        `noshow_fee ${feeEvent.kind} matchId=${matchId} mpId=${feeEvent.mpId} userId=${targetUserId} amountSar=${feeEvent.amountSar.toFixed(2)}`,
        MatchesService.name,
      );
    }

    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastRosterUpdate(matchId, updatedMatch);
      // Ops consoles (no-show counts show in the admin users/matches tables).
      this.realtime.broadcastOps('users');
      this.realtime.broadcastOps('matches');
    } catch (err) {
      this.logger.error(`WS broadcast error on markNoShow: ${(err as Error).message}`);
    }

    // ── Marked player notification — the banner only reaches them if they
    // reopen the match; the bell reaches them anywhere. Best-effort.
    // Only on an actual new MARK — clearing a mark must not say "you were
    // marked". (record() additionally never delivers no_show_marked to the
    // actor, so a self-mark can never notify the host either.) ──
    if (noShow && !wasFlagged) {
      try {
        await this.activitiesService.record({
          actorId: hostId,
          verb: 'no_show_marked',
          matchId,
          recipients: [targetUserId],
          excludeActor: false,
        });
      } catch {
        // best-effort
      }
    }

    return updatedMatch;
  }

  /**
   * Host removes a player from the roster (P1-24). Pre-match only: once a
   * match is InProgress/Completed the roster is the attendance record and
   * the no-show flow (markNoShow + dispute) is the correct lever instead.
   * The host cannot "remove" themselves — cancelling is that flow's exit.
   * Full → Open so the freed spot is immediately joinable; the removed
   * player is told via a directed activity (bell/feed) + best-effort push.
   * Returns the fully populated match (API Contract Rule §2), findOne OUTSIDE tx.
   */
  async removePlayer(hostId: string, matchId: string, targetUserId: string) {
    if (targetUserId === hostId) {
      throw new BadRequestException(
        'Hosts cannot remove themselves — cancel the match instead.',
      );
    }

    // P1-17: set inside the tx when a queue head was promoted into the freed
    // spot — drives the post-commit notification.
    let promoted: WaitlistPromotion | null = null;
    // Run #200 (P2-347): underfunded-head evictions collected in-tx,
    // notified post-commit — never silent.
    let evicted: WaitlistEviction[] = [];
    // P2-193 (run #155): fee snapshot for the removed player's refund push.
    // Re-annotated assignment through a plain let (assigned inside the tx cb).
    let removedRefundSar = 0;

    await this.db.transaction(async (tx) => {
      // Lock the match row FOR UPDATE (P2-49, run #37) — same lock order as
      // joinMatch/leaveMatch/cancelMatch (matches row first). Serializes the
      // roster read + delete + Full→Open flip against concurrent joins.
      const [match] = await tx
        .select({
          id: matches.id,
          host_id: matches.host_id,
          status: matches.status,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      if (match.host_id !== hostId) {
        throw new ForbiddenException('Only the match host can remove players.');
      }

      if (match.status === 'Cancelled') {
        // Run #202 (PR-Agent): a cancelled match can never start — the
        // generic "before the match starts" copy misleads the host. Say why.
        throw new BadRequestException(
          'This match was cancelled — its roster can no longer be changed.',
        );
      }

      if (match.status === 'InProgress' || match.status === 'Completed') {
        throw new BadRequestException(
          'Players can only be removed before the match starts.',
        );
      }

      const [player] = await tx
        .select({
          id: schema.match_players.id,
          fee_paid_sar: schema.match_players.fee_paid_sar,
        })
        .from(schema.match_players)
        .where(
          and(
            eq(schema.match_players.match_id, matchId),
            eq(schema.match_players.user_id, targetUserId),
          ),
        )
        .limit(1);

      if (!player) {
        throw new NotFoundException('Player is not in the match roster.');
      }

      await tx
        .delete(schema.match_players)
        .where(eq(schema.match_players.id, player.id));

      // Slice 4: the HOST removed this player — 100% fee refund ALWAYS
      // (host decision ≠ player fault), inside this tx, before the queue
      // promotion. Per-episode ledger key (run #20 lesson).
      const removedFeeSar = player.fee_paid_sar ? parseFloat(player.fee_paid_sar) : 0;
      if (removedFeeSar > 0) {
        await creditWalletTx(
          tx,
          targetUserId,
          removedFeeSar,
          `refund-join-${player.id}`,
          'REFUND',
          matchId,
        );
        removedRefundSar = removedFeeSar;
      }
      if (match.status === 'Full') {
        // P2-49 (run #36): predicate on the read's premise. A concurrent
        // join flipping Full→Open between our read and this write no longer
        // gets silently reverted — the UPDATE is a no-op instead.
        await tx
          .update(matches)
          .set(withTimestamp({ status: 'Open' }))
          .where(and(eq(matches.id, matchId), eq(matches.status, 'Full')));
      }

      // P1-17 waitlist: freed spot goes to the queue head atomically.
      // Run #200 (P2-333): the removed player was JUST refunded their fee —
      // the seat is still a PAID seat, so the promoted backfill must be
      // charged the same fee (a free seat here was a money-invariant leak:
      // paid roster spot with no payment snapshot). Underfunded heads are
      // skipped by the service (never wedge the kick); their evictions are
      // collected for post-commit notification (P2-347).
      const kickResult = await this.waitlist.promoteNextInTx(tx, matchId, {
        feePriceSar: removedFeeSar > 0 ? removedFeeSar : undefined,
      });
      promoted = kickResult?.promotion ?? null;
      // Concat (matches the sibling promote branches at ~L1990/2033): never
      // let a future second promote call after this one silently drop
      // earlier evictions (run #204 Reviewer-A consistency note; P2-350 class).
      evicted = evicted.concat(kickResult?.evicted ?? []);
    });

    // P1-17: bell + WS for the promoted player (after commit).
    if (promoted) {
      await this.waitlist.notifyPromotion(promoted, matchId);
    }
    // Run #200 (P2-347): kicked-match evictions are never silent either.
    for (const e of evicted as WaitlistEviction[]) {
      await this.waitlist.notifyWaitlistRemoval(e.userId, matchId, e.matchTitle);
    }

    // P1-70 (security audit run-5 R5-1): evict the removed player's sockets
    // from the match room BEFORE the roster broadcast, so they cannot observe
    // post-removal state. evictFromMatch swallows its own errors.
    await this.appGateway.evictFromMatch(matchId, targetUserId);

    const updatedMatch = await this.findOne(matchId);
    try {
      this.appGateway.broadcastRosterUpdate(matchId, updatedMatch);
      this.appGateway.broadcastStatusUpdate(matchId, updatedMatch);
    } catch (err) {
      this.logger.error(`WS broadcast error on removePlayer: ${(err as Error).message}`);
    }

    // Removed-player notification — record() fans out to feed + bell. The
    // recipient is the TARGET (not the actor), so excludeActor stays false.
    // Best-effort: the removal itself is already committed.
    try {
      await this.activitiesService.record({
        actorId: hostId,
        verb: 'player_removed',
        matchId,
        recipients: [targetUserId],
        excludeActor: false,
      });
      await this.notificationsService.sendPushToUsers([targetUserId], {
        key: 'player_removed', // P2-8: text localized per subscriber
        vars: { title: updatedMatch.title },
        data: { type: 'player-removed', matchId },
      });
    } catch (err) {
      this.logger.error(`removePlayer notification failed for ${matchId}: ${(err as Error).message}`);
    }

    // P2-193 (run #155): the fee refund gets its own push quoting the exact
    // amount — player_removed carries no money context, and the credit was
    // previously silent (P2-193's original complaint).
    if (removedRefundSar > 0) {
      try {
        await this.notificationsService.sendPushToUsers([targetUserId], {
          key: 'refund_credited',
          vars: { title: updatedMatch.title, amount: removedRefundSar.toFixed(2) },
          data: { type: 'refund-credited', matchId },
        });
      } catch (err) {
        this.logger.error(`refund_credited push failed for remove ${matchId}: ${(err as Error).message}`);
      }
    }

    return updatedMatch;
  }

  /**
   * Opens a dispute on a match (most commonly a player appealing a no-show
   * mark). Only match participants can open one, and a `no_show` appeal
   * requires the player to actually have been marked no-show.
   *
   * P2-5 contract (run #39): returns the SAME shape as `findMyDispute`
   * ({id,type,status,decision,has_appealed,created_at,updated_at}) — the PWA
   * `useAppeal` hook types this response as `MyDispute`. Previously returned
   * the bare inserted row (raw evidence json, no has_appealed → silent
   * undefined on a typed field).
   */
  async createDispute(
    userId: string,
    matchId: string,
    dto: CreateDisputeDto,
  ): Promise<NonNullable<Awaited<ReturnType<MatchesService['findMyDispute']>>>> {
    const toMyDispute = (
      row: typeof disputes.$inferSelect,
    ): NonNullable<Awaited<ReturnType<MatchesService['findMyDispute']>>> => {
      const evidence = Array.isArray(row.evidence) ? row.evidence : [];
      const hasAppealed = evidence.some((e) => (e as { action?: string }).action === 'appeal');
      return {
        id: row.id,
        type: row.type,
        status: row.status,
        decision: row.decision,
        has_appealed: hasAppealed,
        evidence_count: evidence.length,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    };

    const type = dto.type ?? 'no_show';

    const [match] = await this.db
      .select({ id: matches.id, host_id: matches.host_id })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      throw new NotFoundException(`Match ${matchId} not found.`);
    }

    const [player] = await this.db
      .select({ id: match_players.id, no_show: match_players.no_show })
      .from(match_players)
      .where(and(eq(match_players.match_id, matchId), eq(match_players.user_id, userId)))
      .limit(1);

    if (!player) {
      throw new ForbiddenException('Only match participants can open a dispute.');
    }

    if (type === 'no_show' && !player.no_show) {
      throw new BadRequestException('You have not been marked no-show for this match.');
    }

    // Run #244: evidence attachments. Every path is validated BEFORE any
    // write — managed /media/disputes/<disputeId>/… shape (the DTO already
    // enforces it; re-checked here for non-HTTP callers) AND the referenced
    // dispute must belong to THIS match (a player can only cite uploads made
    // against this match's disputes, never another match's evidence).
    const evidencePaths = await this.validateDisputeEvidencePaths(matchId, dto.evidencePaths);
    const attachEntry =
      evidencePaths.length > 0
        ? { action: 'attach', paths: evidencePaths, at: new Date().toISOString() }
        : null;

    // Attach the player's appeal as evidence on an existing open/reviewing
    // dispute (e.g. the host's mark already auto-opened it) rather than
    // creating a duplicate row. The append runs under a row lock (P2-139) so
    // concurrent appeals / an admin close cannot drop either side's evidence.
    // Run #244: an attachments-only follow-up call (no reason, paths present —
    // the PWA's create→upload→attach flow) appends ONLY the attach entry, so
    // it never fabricates a "(no reason provided)" appeal. Without paths the
    // behavior is byte-identical to before.
    const attachAppeal = async (disputeId: string) => {
      // PR-Agent r5 (run #244): the ≤3 cap must hold per DISPUTE, not per
      // request — repeated calls on the same open dispute would otherwise
      // accumulate unlimited attach entries (and uploaded files) despite the
      // product rule. Existing attach paths are counted first; the new batch
      // is trimmed to the remaining capacity (0 remaining → 409).
      const [existingDispute] = await this.db
        .select({ evidence: disputes.evidence })
        .from(disputes)
        .where(eq(disputes.id, disputeId))
        .limit(1);
      const priorPaths = Array.isArray(existingDispute?.evidence)
        ? (existingDispute.evidence as Array<{ action?: string; paths?: string[] }>).flatMap((e) =>
            e.action === 'attach' && Array.isArray(e.paths) ? e.paths : [],
          )
        : [];
      const remainingCapacity = MAX_DISPUTE_ATTACHMENTS - priorPaths.length;
      if (attachEntry) {
        // PR-Agent r6 (run #244): a partial silent trim would tell the player
        // everything attached while the admin sees fewer proof images — the
        // whole batch fails loudly instead (matches the locked-append check).
        if (attachEntry.paths.length > remainingCapacity) {
          throw new ConflictException(
            `This dispute already carries the maximum of ${MAX_DISPUTE_ATTACHMENTS} evidence attachments.`,
          );
        }
      }
      const entries: DisputeEvidenceEntry[] = [];
      if (dto.reason || !attachEntry) {
        entries.push({
          action: 'appeal',
          reason: dto.reason ?? '(no reason provided)',
          at: new Date().toISOString(),
        });
      }
      if (attachEntry) entries.push(attachEntry);
      return toMyDispute(
        await this.appendDisputeEvidenceAtomically(disputeId, entries.length === 1 ? entries[0] : entries),
      );
    };

    const [existing] = await this.db
      .select({ id: disputes.id, status: disputes.status })
      .from(disputes)
      .where(
        and(
          eq(disputes.match_id, matchId),
          eq(disputes.reporter_id, userId),
          eq(disputes.type, type),
          inArray(disputes.status, ['opened', 'under_review']),
        ),
      )
      .limit(1);

    if (existing) {
      return attachAppeal(existing.id);
    }

    // Insert guarded by the partial unique index `disputes_open_uidx` on
    // (match_id, reporter_id, type) WHERE status IN ('opened','under_review').
    // `onConflictDoNothing` makes the write atomic — a concurrent duplicate
    // appeal returns zero rows instead of inserting a second dispute.
    const [created] = await this.db
      .insert(disputes)
      .values({
        match_id: matchId,
        reporter_id: userId,
        respondent_id: match.host_id,
        type,
        status: 'opened',
        evidence: [
          ...(dto.reason ? [{ reason: dto.reason, at: new Date().toISOString() }] : []),
          ...(attachEntry ? [attachEntry] : []),
        ],
      })
      .onConflictDoNothing()
      .returning();

    if (!created) {
      // A concurrent appeal won the race — re-read the winner's row and attach
      // this appeal as evidence instead of duplicating the dispute.
      const [winner] = await this.db
        .select({ id: disputes.id })
        .from(disputes)
        .where(
          and(
            eq(disputes.match_id, matchId),
            eq(disputes.reporter_id, userId),
            eq(disputes.type, type),
            inArray(disputes.status, ['opened', 'under_review']),
          ),
        )
        .limit(1);

      if (winner) {
        return attachAppeal(winner.id);
      }
      throw new ConflictException('Dispute conflicted; retry.');
    }

    try {
      this.realtime.broadcastOps('disputes');
    } catch (err) {
      this.logger.warn(`ops ping failed on createDispute: ${(err as Error).message}`);
    }

    return toMyDispute(created);
  }

  /**
   * P2-139: append one evidence entry to an OPEN dispute without a lost
   * update. The previous read → JS push → unguarded UPDATE let two concurrent
   * appeals (or an appeal racing an admin close) silently drop one side's
   * evidence. Now the read is `SELECT … FOR UPDATE` inside a tx, the array is
   * built from the LOCKED row, and the UPDATE is status-predicated so a
   * dispute closed under us is never written to.
   */
  private async appendDisputeEvidenceAtomically(
    disputeId: string,
    entryOrEntries: DisputeEvidenceEntry | DisputeEvidenceEntry[],
  ): Promise<typeof disputes.$inferSelect> {
    const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: disputes.id, status: disputes.status, evidence: disputes.evidence })
        .from(disputes)
        .where(eq(disputes.id, disputeId))
        .for('update');

      if (!locked) {
        throw new NotFoundException('Dispute not found.');
      }
      if (locked.status !== 'opened' && locked.status !== 'under_review') {
        throw new ConflictException('Dispute is no longer open.');
      }

      const evidence = Array.isArray(locked.evidence) ? [...locked.evidence] : [];
      // PR-Agent r5 (run #244, race-proof half): the ≤3-attachments cap is
      // enforced HERE under the row lock — the caller's pre-read is only a
      // friendly early 409. A concurrent attach that passed its own pre-read
      // still cannot push the dispute past the product cap.
      const incomingPaths = entries.flatMap((e) => (e.action === 'attach' && Array.isArray(e.paths) ? e.paths : []));
      if (incomingPaths.length > 0) {
        const priorPaths = evidence.flatMap((e) => {
          const entry = e as { action?: string; paths?: string[] };
          return entry.action === 'attach' && Array.isArray(entry.paths) ? entry.paths : [];
        });
        if (priorPaths.length + incomingPaths.length > MAX_DISPUTE_ATTACHMENTS) {
          throw new ConflictException(
            `This dispute already carries the maximum of ${MAX_DISPUTE_ATTACHMENTS} evidence attachments.`,
          );
        }
      }
      evidence.push(...entries);

      const [updated] = await tx
        .update(disputes)
        .set(withTimestamp({ evidence: evidence as never }))
        .where(and(eq(disputes.id, disputeId), inArray(disputes.status, ['opened', 'under_review'])))
        .returning();

      if (!updated) {
        throw new ConflictException('Dispute is no longer open.');
      }
      return updated;
    });
  }

  /**
   * The current user's most recent dispute on a match (any status), or null.
   * Powers the PWA appeal banner: "under review", "resolved", etc.
   * `has_appealed` distinguishes the host's auto-opened mark dispute from one
   * the player has actually attached their appeal to.
   */
  async findMyDispute(userId: string, matchId: string) {
    const [dispute] = await this.db
      .select({
        id: disputes.id,
        type: disputes.type,
        status: disputes.status,
        decision: disputes.decision,
        evidence: disputes.evidence,
        created_at: disputes.created_at,
        updated_at: disputes.updated_at,
      })
      .from(disputes)
      .where(and(eq(disputes.match_id, matchId), eq(disputes.reporter_id, userId)))
      .orderBy(sql`${disputes.created_at} DESC`)
      .limit(1);

    if (!dispute) return null;

    const evidence = Array.isArray(dispute.evidence) ? dispute.evidence : [];
    const hasAppealed = evidence.some(
      (e) => (e as { action?: string }).action === 'appeal',
    );

    return {
      id: dispute.id,
      type: dispute.type,
      status: dispute.status,
      decision: dispute.decision,
      has_appealed: hasAppealed,
      /** Run #244: number of evidence entries (additive field). */
      evidence_count: evidence.length,
      created_at: dispute.created_at,
      updated_at: dispute.updated_at,
    };
  }

  /**
   * Run #244: validate + normalize evidence attachment paths BEFORE any write.
   * Rejects (400) anything that is not a managed /media/disputes/ path, more
   * than MAX_DISPUTE_ATTACHMENTS entries, and paths whose dispute segment does
   * not name a dispute on THIS match. Returns the de-duplicated list.
   */
  private async validateDisputeEvidencePaths(matchId: string, paths: string[] | undefined): Promise<string[]> {
    if (paths === undefined || paths === null) return [];
    if (!Array.isArray(paths)) throw new BadRequestException('evidencePaths must be an array.');
    const unique = [...new Set(paths)];
    if (unique.length === 0) return [];
    if (unique.length > MAX_DISPUTE_ATTACHMENTS) {
      throw new BadRequestException(`At most ${MAX_DISPUTE_ATTACHMENTS} evidence attachments are allowed.`);
    }
    const disputeIds = new Set<string>();
    for (const p of unique) {
      if (typeof p !== 'string' || p.includes('..') || !DISPUTE_PATH_RE.test(p)) {
        throw new BadRequestException('evidencePaths must be managed /media/disputes/ paths.');
      }
      disputeIds.add(p.split('/')[3].toLowerCase());
    }
    const owned = await this.db
      .select({ id: disputes.id })
      .from(disputes)
      .where(and(inArray(disputes.id, [...disputeIds]), eq(disputes.match_id, matchId)));
    const ownedIds = new Set(owned.map((r) => r.id.toLowerCase()));
    for (const id of disputeIds) {
      if (!ownedIds.has(id)) {
        throw new BadRequestException('Evidence attachment does not belong to a dispute on this match.');
      }
    }
    // PR-Agent r1+r3 (run #244): canonicalize the WHOLE path to lowercase —
    // the regex is case-insensitive and every canonical segment (prefix,
    // dispute uuid, sha256 uploadId, ext) is lowercase, so persisting any
    // uppercase variant would strand admin thumbnails on 404s.
    return unique.map((p) => p.toLowerCase());
  }

  /**
   * P2-195 residual (run #172): cross-match "my disputes" mine-list for the
   * player Reports surface. LEFT JOIN matches so a deleted match (match_id is
   * nullable, onDelete: set null) yields null title/date instead of dropping
   * the dispute row. Single 50-row cap page — per-player dispute volume is
   * low; reports keeps its own paged envelope.
   */
  async findMyDisputes(userId: string): Promise<
    Array<{
      id: string;
      type: string;
      status: 'opened' | 'under_review' | 'resolved' | 'rejected';
      decision: string | null;
      has_appealed: boolean;
      created_at: Date;
      updated_at: Date;
      match_title: string | null;
      match_scheduled_at: Date | null;
    }>
  > {
    const rows = await this.db
      .select({
        id: disputes.id,
        type: disputes.type,
        status: disputes.status,
        decision: disputes.decision,
        evidence: disputes.evidence,
        created_at: disputes.created_at,
        updated_at: disputes.updated_at,
        match_title: matches.title,
        match_scheduled_at: matches.scheduled_at,
      })
      .from(disputes)
      .leftJoin(matches, eq(disputes.match_id, matches.id))
      .where(eq(disputes.reporter_id, userId))
      .orderBy(sql`${disputes.created_at} DESC`)
      .limit(50);

    return rows.map((dispute) => {
      const evidence = Array.isArray(dispute.evidence) ? dispute.evidence : [];
      const hasAppealed = evidence.some(
        (e) => (e as { action?: string }).action === 'appeal',
      );
      return {
        id: dispute.id,
        type: dispute.type,
        status: dispute.status,
        decision: dispute.decision,
        has_appealed: hasAppealed,
        created_at: dispute.created_at,
        updated_at: dispute.updated_at,
        match_title: dispute.match_title,
        match_scheduled_at: dispute.match_scheduled_at,
      };
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Player of the Match — Voting & Results
  // ─────────────────────────────────────────────────────────────────────────

  /** Voting window: 24 hours after match completion */
  private static readonly VOTING_WINDOW_HOURS = 24;

  /**
   * Cast or update a Player of the Match vote.
   * Validates: match is completed, voting window is open, voter attended
   * (not no-show), and candidate is not the voter themselves.
   */
  async castVote(
    voterId: string,
    matchId: string,
    candidateId: string,
  ): Promise<
    Awaited<ReturnType<MatchesService['findOne']>> & {
      votedFor: string;
      message: string;
    }
  > {
    // Cannot vote for yourself
    if (voterId === candidateId) {
      throw new BadRequestException('You cannot vote for yourself.');
    }

    // P2-118: the match read, state/window checks, roster checks and the
    // upsert run in one transaction against a FOR UPDATE-locked match row, so
    // a concurrent completeMatch / markNoShow can't admit a stale-state vote.
    await this.db.transaction(async (tx) => {
      const [match] = await tx
        .select({
          id: matches.id,
          status: matches.status,
          scheduled_at: matches.scheduled_at,
          duration_mins: matches.duration_mins,
          completed_at: matches.completed_at,
        })
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1)
        .for('update');

      if (!match) {
        throw new NotFoundException(`Match ${matchId} not found.`);
      }

      const assertVotingOpen = () => {
        if (MatchesService.resolveEffectiveStatus(match) !== 'Completed') {
          throw new BadRequestException(
            `Voting is only available for completed matches. Current status: "${match.status}".`,
          );
        }

        // Check voting window (based on effective completion time — handles a
        // past-due match whose completed_at has not yet been persisted).
        const votingClosesAt = new Date(
          MatchesService.effectiveCompletedAt(match).getTime() +
            MatchesService.VOTING_WINDOW_HOURS * 60 * 60 * 1000,
        );
        if (new Date() > votingClosesAt) {
          throw new BadRequestException('The voting window has closed.');
        }
      };

      assertVotingOpen();

      // Verify voter attended the match (is in roster and not a no-show)
      const [voterPlayer] = await tx
        .select({ id: match_players.id, no_show: match_players.no_show })
        .from(match_players)
        .where(
          sql`${match_players.match_id} = ${matchId} AND ${match_players.user_id} = ${voterId}`,
        )
        .limit(1);

      if (!voterPlayer) {
        throw new BadRequestException(
          'You did not attend this match, so you cannot vote.',
        );
      }

      if (voterPlayer.no_show) {
        throw new BadRequestException(
          'Players who did not show up cannot vote.',
        );
      }

      // Verify candidate also attended (is in roster, not no-show)
      const [candidatePlayer] = await tx
        .select({ id: match_players.id })
        .from(match_players)
        .where(
          sql`${match_players.match_id} = ${matchId} AND ${match_players.user_id} = ${candidateId} AND ${match_players.no_show} = false`,
        )
        .limit(1);

      if (!candidatePlayer) {
        throw new BadRequestException(
          'The selected player did not attend this match.',
        );
      }

      // Re-assert state + window immediately before the write (the window
      // can close while the roster checks run).
      assertVotingOpen();

      // Upsert the vote (unique constraint on match_id + voter_id)
      await tx
        .insert(match_votes)
        .values({
          match_id: matchId,
          voter_id: voterId,
          candidate_id: candidateId,
        })
        .onConflictDoUpdate({
          target: [match_votes.match_id, match_votes.voter_id],
          set: { candidate_id: candidateId, created_at: new Date() },
        });
    });

    // P2-5 (run #38): populated match contract (API Contract Rule §2) — every
    // mutation returns the fully populated match. `votedFor` + `message` are
    // preserved additively so the PWA VoteResult type stays truthful.
    const updatedMatch = await this.findOne(matchId, voterId);
    return {
      ...updatedMatch,
      votedFor: candidateId,
      message: 'Vote recorded.',
    };
  }

  /**
   * Get Player of the Match status for a completed match.
   * - If voting is still open: returns candidates and whether user has voted
   * - If voting is closed: returns the winner (player with most votes) or
   *   no_winner status if tied or no votes were cast
   */
  async getPomResult(matchId: string, userId: string) {
    const [match] = await this.db
      .select({
        id: matches.id,
        status: matches.status,
        scheduled_at: matches.scheduled_at,
        duration_mins: matches.duration_mins,
        completed_at: matches.completed_at,
        pom_winner_id: matches.pom_winner_id,
        pom_announced_at: matches.pom_announced_at,
        // Underfill rule inputs (2026-09-10 KSU incident): a past-due match
        // still Open/Full below its minimum reads as Cancelled here too.
        min_players: matches.min_players,
        total_players:
          sql<number>`(SELECT COUNT(*)::int FROM match_players mp WHERE mp.match_id = ${matches.id})`
            .as('total_players'),
      })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!match) {
      throw new NotFoundException(`Match ${matchId} not found.`);
    }

    if (MatchesService.resolveEffectiveStatus(match) !== 'Completed') {
      return { status: 'not_completed' as const };
    }

    const votingClosesAt = new Date(
      MatchesService.effectiveCompletedAt(match).getTime() +
        MatchesService.VOTING_WINDOW_HOURS * 60 * 60 * 1000,
    );
    const now = new Date();

    // ── Voting still open ──
    if (now < votingClosesAt) {
      // Get eligible candidates (all attendees except the current user)
      const candidates = await this.db
        .select({
          id: users.id,
          fullName: users.full_name,
          avatarUrl: users.avatar_url,
          team: match_players.team,
          isHost: match_players.is_host,
        })
        .from(match_players)
        .innerJoin(users, eq(users.id, match_players.user_id))
        .where(
          sql`${match_players.match_id} = ${matchId}
              AND ${match_players.no_show} = false
              AND ${match_players.user_id} != ${userId}`,
        );

      // Check if user has already voted
      const [existingVote] = await this.db
        .select({ candidateId: match_votes.candidate_id })
        .from(match_votes)
        .where(
          sql`${match_votes.match_id} = ${matchId} AND ${match_votes.voter_id} = ${userId}`,
        )
        .limit(1);

      // Total eligible voters (all attendees who showed up, incl. self)
      const [{ totalEligibleVoters }] = await this.db
        .select({ totalEligibleVoters: sql<number>`COUNT(*)::int` })
        .from(match_players)
        .where(
          sql`${match_players.match_id} = ${matchId} AND ${match_players.no_show} = false`,
        );

      // How many distinct voters have cast a vote so far
      const [{ votedCount }] = await this.db
        .select({ votedCount: sql<number>`COUNT(DISTINCT ${match_votes.voter_id})::int` })
        .from(match_votes)
        .where(sql`${match_votes.match_id} = ${matchId}`);

      return {
        status: 'voting_open' as const,
        completedAt: MatchesService.effectiveCompletedAt(match),
        votingClosesAt,
        hasVoted: !!existingVote,
        votedFor: existingVote?.candidateId ?? null,
        totalEligibleVoters: totalEligibleVoters ?? 0,
        votedCount: votedCount ?? 0,
        candidates: candidates.map((c) => ({
          id: c.id,
          fullName: c.fullName ?? 'Player',
          avatarUrl: c.avatarUrl,
          team: c.team,
          isHost: c.isHost,
        })),
      };
    }

    // ── Voting closed — determine winner ──
    // POTM invariant: a winner MUST be a member of the match roster and not a
    // no-show. Join match_players so votes cast for a player who left (or was
    // never in the lineup) are excluded from the tally.
    const voteCounts = await this.db.execute(sql`
      SELECT
        mv.candidate_id,
        u.full_name,
        u.avatar_url,
        COUNT(*)::int AS vote_count
      FROM ${match_votes} mv
      INNER JOIN ${users} u ON u.id = mv.candidate_id
      INNER JOIN ${match_players} mp
        ON mp.match_id = mv.match_id
       AND mp.user_id = mv.candidate_id
       AND mp.no_show = false
      WHERE mv.match_id = ${matchId}
      GROUP BY mv.candidate_id, u.full_name, u.avatar_url
      ORDER BY vote_count DESC
      LIMIT 5
    `);

    const results = voteCounts as unknown as Array<{
      candidate_id: string;
      full_name: string | null;
      avatar_url: string | null;
      vote_count: number;
    }>;

    if (results.length === 0) {
      return { status: 'no_votes' as const };
    }

    // Check for tie at the top
    const topCount = results[0].vote_count;
    const tiedWinners = results.filter((r) => r.vote_count === topCount);

    if (tiedWinners.length > 1) {
      return { status: 'no_winner' as const };
    }

    const winner = results[0];

    // ── Announce winner exactly once (persist + WS broadcast + push) ──
    await this.announcePomWinner(matchId, match.pom_winner_id, match.pom_announced_at, {
      id: winner.candidate_id,
      fullName: winner.full_name ?? 'Player',
      avatarUrl: winner.avatar_url,
      voteCount: winner.vote_count,
    });

    return {
      status: 'completed' as const,
      winner: {
        id: winner.candidate_id,
        fullName: winner.full_name ?? 'Player',
        avatarUrl: winner.avatar_url,
      },
      voteCount: winner.vote_count,
      results: results.map((r) => ({
        id: r.candidate_id,
        fullName: r.full_name ?? 'Player',
        avatarUrl: r.avatar_url,
        voteCount: r.vote_count,
      })),
    };
  }

  /**
   * Persist the POTM winner and notify attendees exactly once.
   * Idempotent via pom_announced_at — subsequent calls no-op.
   */
  private async announcePomWinner(
    matchId: string,
    existingWinnerId: string | null,
    announcedAt: Date | null,
    winner: { id: string; fullName: string; avatarUrl: string | null; voteCount: number },
  ): Promise<void> {
    if (announcedAt && existingWinnerId === winner.id) {
      return; // already announced for this winner
    }

    // Persist winner + announcement timestamp (idempotent gate).
    await this.db
      .update(matches)
      .set(
        withTimestamp({
          pom_winner_id: winner.id,
          pom_announced_at: new Date(),
        }),
      )
      .where(eq(matches.id, matchId));

    const payload = {
      matchId,
      winner: { id: winner.id, fullName: winner.fullName, avatarUrl: winner.avatarUrl },
      voteCount: winner.voteCount,
    };

    // Real-time broadcast to open clients.
    try {
      this.appGateway.broadcastPomDecided(matchId, payload);
    } catch (err) {
      this.logger.error(`WS broadcast failed for POTM ${matchId}: ${(err as Error).message}`);
    }

    // Web-push to attendees (fire-and-forget, config-gated).
    this.notificationsService
      .sendPomDecidedNotification(matchId, payload)
      // P2-169 (run #115): logged + Sentry'd, not swallowed.
      .catch((err: unknown) =>
        reportFanOutError('matches.pom-push', err),
      );

    // Fan out "pom_decided" to match participants (including the winner).
    const participants = await this.db
      .select({ user_id: match_players.user_id })
      .from(match_players)
      .where(eq(match_players.match_id, matchId));
    await this.activitiesService
      .record({
        actorId: winner.id,
        verb: 'pom_decided',
        matchId,
        subjectId: winner.id,
        recipients: participants.map((p) => p.user_id),
        excludeActor: false,
      })
      // P2-169 (run #115): logged + Sentry'd, not swallowed.
      .catch((err: unknown) =>
        reportFanOutError('matches.pom-activity', err),
      );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // (Player reviews removed — POTM is the sole post-match recognition.)
  // ─────────────────────────────────────────────────────────────────────────
}
