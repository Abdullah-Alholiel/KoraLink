import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, and, inArray, lt, or, isNotNull } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as webpush from 'web-push';
import * as Sentry from '@sentry/node';
import {
  normalizePushLocale,
  renderPushText,
  type PushKey,
  type PushLocale,
  type PushVars,
} from './push-text';
import {
  assertSafePushEndpoint,
  DEFAULT_PUSH_HOST_ALLOWLIST,
} from '../../common/security/push-endpoint.validator';
import { SUPPORT_CONTACT_EMAIL } from '../../common/constants';
import { SubscribeDto } from './dto/notifications.dto';
import * as schema from '../../database/schema';
import { broadcast_deliveries, push_subscriptions, match_players, users, user_notification_prefs, venue_reviews, type NotificationCategory } from '../../database/schema';

/**
 * P0-5 (run #28): the canonical mapping from a `PushKey` (semantic catalog) to
 * a per-user preference category. The DM push uses the inline form, not a
 * `PushKey`, and threads `category: 'chat'` directly (conversations.service.ts
 * — see the parallel inline-form type change in `sendPushToUsers`).
 */
const CATEGORY_BY_KEY: Partial<Record<PushKey, NotificationCategory>> = {
  match_starting_soon: 'match',
  match_starting_24h: 'match',
  players_needed: 'match',
  players_needed_renudge: 'match',
  match_cancelled: 'match',
  match_rescheduled: 'match',
  player_removed: 'match',
  pom_decided: 'match',
  report_resolved: 'system',
  report_dismissed: 'system',
  waitlist_promoted: 'match',
  waitlist_closed: 'match',
  waitlist_removed: 'match',
  venue_review_prompt: 'match',
};

type DB = PostgresJsDatabase<typeof schema>;

// P2-82 (run #69): the service consumes the validated SubscribeDto from the
// controller boundary (class DTO — visible to the global ValidationPipe).
// The old locally-declared interface is gone so the two shapes cannot drift.

/**
 * Push payload accepted by sendPushToUsers / sendPushDetailed — the inline
 * form (composer text) or the semantic-key form (rendered per-subscription
 * locale). Extracted run #250 so the wrapper + detailed method cannot drift.
 */
type PushPayload =
  | {
      title: string;
      body: string;
      data: { type: string; matchId?: string; conversationId?: string; reportId?: string; venueId?: string };
      // P0-5 (run #28): the inline form now carries an optional
      // `category` so the per-category mute gate can drop a chat
      // push for a user who has muted `chat`. Omitting the field is
      // permitted for backwards compatibility with any caller that
      // doesn't opt in — those pushes simply aren't gated by
      // category (the global `push_muted` + quiet hours still apply).
      category?: NotificationCategory;
    }
  // P2-8 (run #24): semantic-key form — text is rendered per-subscription
  // from push-text.ts using the subscription's stored locale.
  | { key: PushKey; vars?: PushVars; data: { type: string; matchId?: string; conversationId?: string; reportId?: string; venueId?: string } };

/** Per-USER fan-out outcome (see sendPushDetailed). */
export interface PushFanOutResult {
  usersReached: number;
  deliveredDevices: number;
  usersSkipped: number;
  usersFailed: number;
}

/** Fan-out chunk size (run #250): bounds concurrent web-push sockets. */
const PUSH_FANOUT_CHUNK = 200;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  /**
   * P2-43 (run #37): a subscription untouched (no re-subscribe bump) for this
   * many days is considered a dead device and swept nightly. 90d mirrors the
   * board item's proposal and comfortably exceeds browser push-key rotation
   * cadences (~weeks) for ACTIVE devices.
   */
  static readonly STALE_SUBSCRIPTION_DAYS = 90;
  private vapidConfigured = false;
  // P0-8 (run #26): the push-host allowlist is the default set + any
  // operator-supplied overrides via ADMIN_PUSH_HOST_ALLOWLIST (comma-separated).
  // Computed once at construction (config is immutable per process) and
  // passed to every assertSafePushEndpoint call.
  private readonly hostAllowlist: ReadonlySet<string>;

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly config: ConfigService,
  ) {
    const publicKey = this.config.get<string>('VAPID_PUBLIC_KEY');
    const privateKey = this.config.get<string>('VAPID_PRIVATE_KEY');
    const subject = this.config.get<string>('VAPID_SUBJECT', `mailto:${SUPPORT_CONTACT_EMAIL}`);

    if (publicKey && privateKey) {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      this.vapidConfigured = true;
    } else {
      this.logger.warn(
        'Web Push VAPID keys not configured — push notifications disabled. Set VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY.',
      );
    }

    const extra = this.config.get<string>('ADMIN_PUSH_HOST_ALLOWLIST', '');
    const merged = new Set<string>(DEFAULT_PUSH_HOST_ALLOWLIST);
    for (const host of extra.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      merged.add(host);
    }
    this.hostAllowlist = merged;
  }

  /**
   * Store a push subscription for a user.
   * Uses upsert on endpoint to handle re-subscriptions.
   *
   * P0-8 (run #26): the endpoint is validated against the push-host
   * allowlist (HTTPS-only, port 443, no private/loopback/link-local IPs) at
   * the entry point. A bad subscription is rejected with 400 BEFORE the DB
   * write — the table is always clean of SSRF endpoints.
   */
  async subscribe(
    userId: string,
    sub: SubscribeDto,
    userAgent?: string,
    locale = 'ar', // run #70: Arabic-first default (P2-72 alignment; was 'en')
  ) {
    assertSafePushEndpoint(sub.endpoint, this.hostAllowlist);

    await this.db
      .insert(push_subscriptions)
      .values({
        user_id: userId,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        user_agent: userAgent ?? null,
        locale,
      })
      .onConflictDoUpdate({
        target: [push_subscriptions.endpoint],
        set: {
          // P2-416: re-bind the endpoint to the CURRENT account. Without this a
          // shared device keeps delivering account A's pushes after B logs in.
          user_id: userId,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
          user_agent: userAgent ?? null,
          locale,
          updated_at: new Date(),
        },
      });

    return { subscribed: true };
  }

  /**
   * Remove a push subscription by endpoint.
   */
  async unsubscribe(userId: string, endpoint: string) {
    await this.db
      .delete(push_subscriptions)
      .where(
        and(
          eq(push_subscriptions.user_id, userId),
          eq(push_subscriptions.endpoint, endpoint),
        ),
      );

    return { unsubscribed: true };
  }

  /**
   * P2-43 (run #37): sweep subscriptions whose device has been silent for
   * STALE_SUBSCRIPTION_DAYS. `updated_at` is bumped on every re-subscribe
   * (the PWA re-subscribes when the push key rotates), so a subscription
   * untouched for 90 days belongs to a device that is gone: uninstalled,
   * reset, or permission revoked WITHOUT the browser delivering a 404/410 to
   * our per-send prune (notifications.service.ts send path). Those rows
   * otherwise accumulate forever — every send fans out to dead endpoints
   * (latency + wasted web-push quota + Map/driver churn).
   *
   * Complements, never replaces, the per-send 404/410 prune: that path needs
   * the push service to TELL us; this one catches silent deaths.
   *
   * Returns the number of rows deleted (0 = nothing stale).
   */
  async sweepStaleSubscriptions(): Promise<number> {
    const staleCutoff = new Date(Date.now() - NotificationsService.STALE_SUBSCRIPTION_DAYS * 24 * 60 * 60 * 1000);

    const deleted = await this.db
      .delete(push_subscriptions)
      .where(lt(push_subscriptions.updated_at, staleCutoff))
      .returning({ id: push_subscriptions.id });

    if (deleted.length > 0) {
      this.logger.log(
        `P2-43 stale-subscription sweep: removed ${deleted.length} subscription(s) untouched for ${NotificationsService.STALE_SUBSCRIPTION_DAYS}d`,
      );
    }
    return deleted.length;
  }

  /**
   * Get all subscriptions for a user (for sending notifications).
   */
  async getUserSubscriptions(userId: string) {
    return this.db
      .select({
        endpoint: push_subscriptions.endpoint,
        p256dh: push_subscriptions.p256dh,
        auth: push_subscriptions.auth,
      })
      .from(push_subscriptions)
      .where(eq(push_subscriptions.user_id, userId));
  }

  /**
   * Get the distinct set of users on a match's roster (POTM push audience).
   * Delivery preferences (mute / quiet hours) are enforced downstream by
   * sendPushToUsers — do NOT re-join push_subscriptions here.
   */
  private async getMatchRosterUserIds(matchId: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ user_id: match_players.user_id })
      .from(match_players)
      .where(eq(match_players.match_id, matchId));

    return rows.map((r) => r.user_id);
  }

  /**
   * Quiet-hours test (P1-20). Riyadh-local wall clock; supports windows that
   * wrap midnight (e.g. 23→07: quiet when hour >= 23 OR hour < 07) and
   * same-hour windows (start === end ⇒ always quiet).
   */
  static isInQuietHours(
    now: Date,
    startHour: number,
    endHour: number,
    timeZone = 'Asia/Riyadh',
  ): boolean {
    const hour = parseInt(
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hour12: false,
        timeZone,
      }).format(now),
      10,
    );
    if (startHour === endHour) return true;
    if (startHour < endHour) {
      return hour >= startHour && hour < endHour;
    }
    return hour >= startHour || hour < endHour; // wraps midnight
  }

  /**
   * Generic web-push to a list of users' subscribed devices (US10).
   * Gracefully no-ops when VAPID keys are not configured or the users have
   * no subscriptions. Invalid/expired subscriptions are pruned.
   *
   * P1-20: per-user delivery preferences are joined in and enforced —
   * `push_muted` silences a user entirely; an enabled quiet-hours window
   * (Riyadh-local, may wrap midnight) suppresses deliveries inside it.
   *
   * Legacy shape (run #250): returns accepted DEVICE deliveries. Callers
   * that need truthful per-USER ops stats use sendPushDetailed().
   */
  async sendPushToUsers(userIds: string[], payload: PushPayload): Promise<number> {
    return (await this.sendPushDetailed(userIds, payload)).deliveredDevices;
  }

  /**
   * Per-USER fan-out result (run #250, PR #331 independent review): the
   * device-level count alone lied for ops stats — a user with two devices
   * counted twice, while muted / quiet-hours / no-subscription users fell
   * out of the number entirely (broadcast `failed` could go NEGATIVE).
   *   usersReached  = at least one device accepted the push
   *   usersFailed   = every send attempt errored (4xx/5xx/transport)
   *   usersSkipped  = nothing attempted (muted, quiet hours, no
   *                   subscription, or unusable stored endpoint)
   */
  async sendPushDetailed(
    userIds: string[],
    payload: PushPayload,
    ledger?: { activityId: string },
  ): Promise<PushFanOutResult> {
    if (!this.vapidConfigured || userIds.length === 0) {
      // P2-433: a ledgered broadcast still records WHY nobody got a push
      // (push disabled / empty audience) — the bell row already exists.
      if (ledger && userIds.length > 0) {
        await this.writeDeliveryLedger(
          ledger.activityId,
          userIds.map((uid) => ({
            activity_id: ledger.activityId,
            user_id: uid,
            status: 'skipped',
            detail: this.vapidConfigured ? 'empty audience' : 'push not configured',
          })),
        );
      }
      return { usersReached: 0, deliveredDevices: 0, usersSkipped: userIds.length, usersFailed: 0 };
    }

    const subs = await this.db
      .select({
        // P0-5 (run #28): need user_id on the row to look up muted categories.
        user_id: push_subscriptions.user_id,
        endpoint: push_subscriptions.endpoint,
        p256dh: push_subscriptions.p256dh,
        auth: push_subscriptions.auth,
        locale: push_subscriptions.locale,
        push_muted: users.push_muted,
        quiet_enabled: users.quiet_hours_enabled,
        quiet_start: users.quiet_start_hour,
        quiet_end: users.quiet_end_hour,
      })
      .from(push_subscriptions)
      .innerJoin(users, eq(users.id, push_subscriptions.user_id))
      .where(inArray(push_subscriptions.user_id, userIds));    // P0-5 (run #28): per-category mute map. Fetched once for the whole fan-out
    // so a 100-sub push is one join, not 100. Resolves from CATEGORY_BY_KEY
    // for the `key` form, and the inline form's `category` field (DM push
    // threads `category: 'chat'` directly — see conversations.service.ts:308).
    // For the inline form without an explicit `category`, no category gate
    // applies (the global `push_muted` + quiet hours still do).
    const pushCategory: NotificationCategory | null =
      'key' in payload
        ? CATEGORY_BY_KEY[payload.key] ?? null
        : payload.category ?? null;    const mutedByUser = new Map<string, Set<NotificationCategory>>();
    if (pushCategory) {
      const mutes = await this.db
        .select({
          user_id: user_notification_prefs.user_id,
          category: user_notification_prefs.category,
        })
        .from(user_notification_prefs)
        .where(
          and(
            inArray(user_notification_prefs.user_id, userIds),
            eq(user_notification_prefs.muted, true),
            eq(user_notification_prefs.category, pushCategory),
          ),
        );
      for (const m of mutes) {
        if (!mutedByUser.has(m.user_id)) mutedByUser.set(m.user_id, new Set());
        mutedByUser.get(m.user_id)!.add(m.category);
      }
    }    const now = new Date();

    // Delivery stats are PER USER (usersReached/usersSkipped/usersFailed),
    // not per device — group the subscription rows first.
    const byUser = new Map<
      string,
      { subs: (typeof subs)[number][]; delivered: number; errored: number }
    >();
    for (const sub of subs) {
      let g = byUser.get(sub.user_id);
      if (!g) {
        g = { subs: [], delivered: 0, errored: 0 };
        byUser.set(sub.user_id, g);
      }
      g.subs.push(sub);
    }

    // P2-433 (run #259): per-delivery ledger. Skip reasons accumulate here
    // during the fan-out; delivered/failed are DERIVED from byUser after the
    // loop (a multi-device user is delivered if ANY device got it). Flushed
    // as ONE batched insert at the end — no per-send DB writes in the hot
    // path, and the broadcast bell row exists before sendPushDetailed is
    // called (bell-first ordering, run #250), so the FK is always satisfiable.
    const skipReasons = new Map<string, string>();
    const firstErrorByUser = new Map<string, string>();
    const ledgerActivityId = ledger?.activityId ?? null;

    let sent = 0;

    const sendOne = async (sub: (typeof subs)[number]): Promise<void> => {
      // P1-20 delivery preferences.
      if (sub.push_muted) {
        skipReasons.set(sub.user_id, 'push muted');
        return;
      }
      if (
        sub.quiet_enabled &&
        NotificationsService.isInQuietHours(now, sub.quiet_start, sub.quiet_end)
      ) {
        skipReasons.set(sub.user_id, 'quiet hours');
        return;
      }
      // P0-5 (run #28): per-category mute gate. Resolve from the
      // precomputed `pushCategory` for the `key` form, and check the
      // user's muted set in O(1). Drops the sub BEFORE the SSRF + render
      // work (saves a cache miss + a useless payload build).
      if (pushCategory && mutedByUser.get(sub.user_id)?.has(pushCategory)) {
        skipReasons.set(sub.user_id, `category muted: ${pushCategory}`);
        return;
      }
      // P0-8 (run #26): defense-in-depth re-validation at send time. A DB
      // row that pre-dates the rule (or one written by a non-API path)
      // is still rejected before web-push fetches the endpoint. Uniform
      // 5xx capture (run #25 Sentry gate) ensures operators learn about
      // any leakage attempts; the row stays in the table until the
      // 404/410 prune path runs (it never will for a private IP, so the
      // row is harmless garbage until manually cleaned).
      try {
        assertSafePushEndpoint(sub.endpoint, this.hostAllowlist);
      } catch (err) {
        this.logger.warn(
          `push-send: invalid stored endpoint ${sub.endpoint.slice(0, 24)}…: ${(err as Error).message}`,
        );
        Sentry.captureException(err, {
          tags: {
            channel: 'web-push-validate',
            endpoint_prefix: sub.endpoint.slice(0, 24),
          },
        });
        skipReasons.set(sub.user_id, 'invalid stored endpoint');
        return;
      }
      // P1-5: per-subscription locale (deep-link +, since P2-8, push TEXT).
      const locale: PushLocale = normalizePushLocale(sub.locale);
      const title =
        'key' in payload ? renderPushText(payload.key, payload.vars ?? {}, locale).title : payload.title;
      const body =
        'key' in payload ? renderPushText(payload.key, payload.vars ?? {}, locale).body : payload.body;
      const body2 = JSON.stringify({
        title,
        body,
        data: { ...payload.data, locale },
      });
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body2,
        );
        sent += 1;
        byUser.get(sub.user_id)!.delivered += 1;
      } catch (err) {
        byUser.get(sub.user_id)!.errored += 1;
        if (!firstErrorByUser.has(sub.user_id)) {
          firstErrorByUser.set(
            sub.user_id,
            String((err as Error)?.message ?? err).slice(0, 500),
          );
        }
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode === 404 || statusCode === 410) {
          // Subscription no longer valid — prune it.
          await this.db
            .delete(push_subscriptions)
            .where(eq(push_subscriptions.endpoint, sub.endpoint));
        }
        this.logger.debug(
          `Push failed for ${sub.endpoint.slice(0, 20)}…: ${(err as Error).message}`,
        );
        // Run #24 Reviewer-A: 5xx/timeout failures were invisible to
        // Sentry (debug log only) — a systemic endpoint outage would
        // produce zero signals while push silently stopped.
        //
        // Run #25 Reviewer-A refinement: only TRANSPORT-level failures
        // (5xx, or no statusCode at all = timeout/network) are captured.
        // Per-subscription 4xx (429 rate-limit, 400 bad payload) is
        // expected noise that would otherwise flood Sentry on a single
        // bad endpoint. The status_code tag keeps any 4xx spike
        // filterable from the debug log line above.
        if (statusCode === undefined || statusCode >= 500) {
          Sentry.captureException(err, {
            tags: {
              channel: 'web-push',
              endpoint_prefix: sub.endpoint.slice(0, 24),
              status_code: String(statusCode ?? 'timeout'),
            },
          });
        }
      }    };

    // Chunked fan-out (run #250, PR #331 review): one allSettled over EVERY
    // subscription opened every socket + held every payload at once.
    // Sequential chunks of PUSH_FANOUT_CHUNK bound concurrency and memory;
    // allSettled inside a chunk keeps per-sub pruning independent.
    let firstRejection: unknown;
    let rejectedCount = 0;
    const reasonSamples = new Set<string>();
    for (let i = 0; i < subs.length; i += PUSH_FANOUT_CHUNK) {
      const chunk = subs.slice(i, i + PUSH_FANOUT_CHUNK);
      const results = await Promise.allSettled(chunk.map((s) => sendOne(s)));
      for (const r of results) {
        if (r.status !== 'rejected') continue;
        rejectedCount += 1;
        if (rejectedCount === 1) {
          firstRejection = r.reason;
          this.logger.warn(
            `Push fan-out task failed (1/${subs.length}): ${(r.reason as Error)?.message ?? String(r.reason)}`,
          );
        } else {
          this.logger.debug(
            `Push fan-out task failed: ${(r.reason as Error)?.message ?? String(r.reason)}`,
          );
        }
        if (reasonSamples.size < 3) {
          reasonSamples.add((r.reason as Error)?.message ?? String(r.reason));
        }
      }
    }

    let usersReached = 0;
    let usersFailed = 0;
    let usersSkipped = 0;
    for (const g of byUser.values()) {
      if (g.delivered > 0) usersReached += 1;
      else if (g.errored > 0) usersFailed += 1;
      else usersSkipped += 1;
    }
    // Users with NO subscription row never enter byUser (the subs query
    // joins push_subscriptions) — they are skipped, not missing: the three
    // counters MUST reconcile with recipients (PR-Agent r5).
    const noSubUsers = userIds.length > byUser.size ? userIds.length - byUser.size : 0;
    usersSkipped += noSubUsers;
    // vapidConfigured=false short-circuit: every user is skipped.

    // Never let an unexpected (non-send) failure crash a caller mid-fan-out.
    // P2-125: rejected tasks were debug-only (invisible). Warn the FIRST
    // rejection (details) and keep the rest at debug — a systemic provider
    // outage rejects every task, so per-task warns would flood the log; the
    // ONE aggregated Sentry capture below carries rejected_count/total.
    if (rejectedCount > 0) {
      Sentry.captureException(firstRejection, {
        tags: { scope: 'notifications.push-fanout' },
        extra: {
          rejected_count: rejectedCount,
          total: subs.length,
          rejection_samples: [...reasonSamples],
        },
      });
    }
    // P2-433: flush the per-delivery ledger (one batched write per 2000
    // recipients). delivered/failed derive from byUser; skipped rows carry
    // the reason captured during the fan-out. onConflictDoNothing makes a
    // replayed send idempotent (first outcome wins). A ledger failure is
    // logged, never thrown — the pushes already went out.
    if (ledgerActivityId) {
      const rows = userIds.map((uid) => {
        const g = byUser.get(uid);
        if (!g) {
          return {
            activity_id: ledgerActivityId,
            user_id: uid,
            status: 'skipped',
            detail: 'no subscription',
          };
        }
        if (g.delivered > 0) {
          return { activity_id: ledgerActivityId, user_id: uid, status: 'delivered', detail: null };
        }
        if (g.errored > 0) {
          return {
            activity_id: ledgerActivityId,
            user_id: uid,
            status: 'failed',
            detail: firstErrorByUser.get(uid) ?? 'web-push error',
          };
        }
        return {
          activity_id: ledgerActivityId,
          user_id: uid,
          status: 'skipped',
          detail: skipReasons.get(uid) ?? 'skipped',
        };
      });
      await this.writeDeliveryLedger(ledgerActivityId, rows);
    }

    return { usersReached, deliveredDevices: sent, usersSkipped, usersFailed };
  }

  /**
   * P2-433 (run #259): persist broadcast per-delivery rows. Batched
   * (2000-row chunks vs the 65535-bind ceiling), conflict-tolerant
   * (unique activity+user index; first outcome wins on replay), and
   * best-effort — a ledger write failure is logged, never thrown, so the
   * notification path keeps its fire-and-forget safety.
   */
  private async writeDeliveryLedger(
    activityId: string,
    rows: Array<{
      activity_id: string;
      user_id: string;
      status: string;
      detail: string | null;
    }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    // Per-chunk resilience (PR-Agent #358 r1): a failure in one chunk must
    // not abort the remaining chunks — later recipients would lose their
    // rows entirely. Each chunk is independent (unique-key conflict-tolerant
    // inserts); failures are counted and reported once with the totals.
    //
    // P2-513 (run #305): truthful counters — `.returning()` yields ONLY the
    // rows actually inserted (postgres.js returns [] when every row of the
    // chunk conflicted), so `written` no longer counts replayed rows that
    // onConflictDoNothing silently skipped. The omitted rows are surfaced as
    // `skipped` (unique activity+user conflicts) and the error log reports
    // both, so "written=N skipped=M" is the real ledger delta.
    let written = 0;
    let skipped = 0;
    let failed = 0;
    let firstError: string | null = null;
    for (let i = 0; i < rows.length; i += 2000) {
      const chunk = rows.slice(i, i + 2000);
      try {
        const inserted = (await this.db
          .insert(broadcast_deliveries)
          .values(chunk)
          .onConflictDoNothing()
          .returning({ userId: broadcast_deliveries.user_id })) as Array<{ userId: string }>;
        written += inserted.length;
        skipped += chunk.length - inserted.length;
      } catch (err) {
        failed += chunk.length;
        firstError ??= (err as Error).message;
      }
    }
    if (failed > 0) {
      this.logger.error(
        `broadcast delivery ledger partially written (activity ${activityId}): written=${written} skipped=${skipped} failed=${failed}: ${firstError}`,
      );
    } else if (skipped > 0) {
      this.logger.log(
        `broadcast delivery ledger written with replayed-row skips (activity ${activityId}): written=${written} skipped=${skipped}`,
      );
    }
  }


  /**
   * Send a "Player of the Match decided" push notification to every attendee
   * of a match. Gracefully no-ops when VAPID keys are not configured (in-app
   * WebSocket broadcast still delivers the result to open clients).
   *
   * P2-27 (run #17): routes through sendPushToUsers so POTM pushes honor the
   * same per-user delivery preferences as every other push — push_muted users
   * are skipped, enabled quiet-hours windows (Riyadh-local) suppress delivery,
   * and each subscription's stored locale is injected (worker/index.js reads
   * data.locale for the deep-link; previously POTM deep-links always defaulted
   * to /en). The winner object lives in the WS broadcast payload, not here.
   */
  async sendPomDecidedNotification(
    matchId: string,
    payload: { matchId: string; winner: { id: string; fullName: string; avatarUrl: string | null }; voteCount: number },
  ): Promise<number> {
    if (!this.vapidConfigured) {
      return 0;
    }

    const userIds = await this.getMatchRosterUserIds(matchId);

    // P2-8 (run #24): semantic key — text localized per subscription locale.
    return this.sendPushToUsers(userIds, {
      key: 'pom_decided',
      vars: { winnerName: payload.winner.fullName },
      data: { type: 'pom-decided', matchId: payload.matchId },
    });
  }

  /**
   * P2-254 (run #237): invite the paying roster of a completed match to rate
   * the venue (booking-verified reviews, P1-55 — can_review is computed on
   * GET /venues/:id/reviews; this is the only thing that brings players there).
   *
   * Audience: roster rows of THIS match where is_host = true OR
   * fee_paid_sar IS NOT NULL (free-riders / never-charged rows cannot
   * leave a booking-verified review anyway).
   *
   * Dedupe: there is NO in-app notifications table (the bell is fed by
   * `activities`, which has no unique key), so a prompt ledger would need a
   * migration. The durable no-migration guard is `venue_reviews`
   * (UNIQUE venue_id+user_id): a player who already reviewed this venue is
   * never prompted again. Per-match single-fire is guaranteed by the callers
   * (completion is a one-shot status transition).
   *
   * Returns the number of subscriptions the push reached (0 when VAPID is
   * not configured or nobody is eligible).
   */
  async sendReviewPromptNotification(
    matchId: string,
    venueId: string,
    venueName: string,
  ): Promise<number> {
    if (!this.vapidConfigured) {
      return 0;
    }

    const eligibleRows = await this.db
      .selectDistinct({ user_id: match_players.user_id })
      .from(match_players)
      .where(
        and(
          eq(match_players.match_id, matchId),
          or(eq(match_players.is_host, true), isNotNull(match_players.fee_paid_sar)),
        ),
      );
    const eligible = eligibleRows.map((r) => r.user_id);
    if (eligible.length === 0) return 0;

    const reviewedRows = await this.db
      .select({ user_id: venue_reviews.user_id })
      .from(venue_reviews)
      .where(and(eq(venue_reviews.venue_id, venueId), inArray(venue_reviews.user_id, eligible)));
    const reviewed = new Set(reviewedRows.map((r) => r.user_id));
    const recipients = eligible.filter((id) => !reviewed.has(id));
    if (recipients.length === 0) return 0;

    this.logger.log(
      `venue_review_prompt match=${matchId} venue=${venueId} recipients=${recipients.length} already_reviewed=${reviewed.size}`,
    );

    return this.sendPushToUsers(recipients, {
      key: 'venue_review_prompt',
      vars: { venueName },
      data: { type: 'venue-review-prompt', venueId, matchId },
    });
  }
}
