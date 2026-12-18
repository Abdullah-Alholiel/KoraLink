import { Injectable, Logger } from '@nestjs/common';
// VALUE import, not `import type`: the DI token is emitted from
// design:paramtypes — a type-only import erases it to `Function` and Nest
// boot-fails with "can't resolve dependencies of the HeartbeatService"
// (caught live by the staging restart; jest doubles hide it).
import { ConfigService } from '@nestjs/config';

/**
 * t_21195f09 (owner P1 observability, 2026-12-16): job heartbeats.
 *
 * Every in-process cron reports ONE outbound GET after each SUCCESSFUL run
 * when its push URL is configured:
 *
 *   HEARTBEAT_URL_WALLET_RECONCILE   (wallet-topup-reconcile, every 5 min)
 *   HEARTBEAT_URL_MATCH_AUTOCOMPLETE (auto-complete-past-matches, every 5 min)
 *   HEARTBEAT_URL_POTM_FINALIZE      (finalize-pom-voting, every 5 min)
 *   HEARTBEAT_URL_PUSH_SWEEP         (notifications-sweep-stale-subscriptions, daily)
 *
 * An outside monitor (Healthchecks.io "ping" URL, Uptime Kuma push URL —
 * both accept a plain GET) alerts when the expected cadence goes silent:
 * the scheduler process being up is NOT proof the job ran (a wedged event
 * loop or a throws-every-tick job stays "healthy" on liveness probes).
 *
 * Contract:
 * - Unset env = strict no-op (zero outgoing requests, zero logs) — staging
 *   and local dev never phone home.
 * - Fired ONLY on success. A failing tick must NOT silence the monitor —
 *   the missed check-in IS the alert.
 * - Best-effort: never throws, never blocks the scheduler longer than the
 *   3 s timeout. A dead/absent monitor logs a warn once per attempt and
 *   moves on (heartbeat failure must never fail the job it reports on).
 * - `fire()` takes the job name; the env lookup happens per call so tests
 *   and env reloads need no re-construction.
 */
export const HEARTBEAT_JOBS = [
  'WALLET_RECONCILE',
  'MATCH_AUTOCOMPLETE',
  'POTM_FINALIZE',
  'PUSH_SWEEP',
] as const;

export type HeartbeatJob = (typeof HEARTBEAT_JOBS)[number];

const HEARTBEAT_TIMEOUT_MS = 3_000;

@Injectable()
export class HeartbeatService {
  // P2-495 (run #281): structured logging — console output bypassed Pino, so
  // heartbeat failures never landed in journald with the service context.
  private readonly logger = new Logger(HeartbeatService.name);

  constructor(private readonly config: ConfigService) {}

  /** Read the push URL for a job (public for tests/diagnostics). */
  urlFor(job: HeartbeatJob): string | undefined {
    const url = this.config.get<string>(`HEARTBEAT_URL_${job}`);
    return url && url.trim() !== '' ? url.trim() : undefined;
  }

  /**
   * Report one successful run. Resolves (never rejects) after the request
   * settles or the timeout fires; `true` = ping sent and answered 2xx.
   */
  async fire(job: HeartbeatJob): Promise<boolean> {
    const url = this.urlFor(job);
    if (!url) return false; // unset = no-op, the default everywhere today

    try {
      const res = await fetch(url, {
        // A GET is the contract for BOTH Healthchecks.io and Uptime Kuma
        // push monitors; keep-alive off so a dying monitor never pins a
        // socket in the scheduler's event loop.
        method: 'GET',
        keepalive: false,
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
      });
      if (!res.ok) {
        // Body is never read/logged (monitor URLs are secrets-adjacent;
        // only the status code is diagnostic).
        this.logger.warn(
          `[heartbeat] ${job} monitor answered HTTP ${res.status} — check the monitor's own dashboard`,
        );
        return false;
      }
      return true;
    } catch {
      // Timeout / DNS / refused: the OUTSIDE monitor being down must never
      // fail the job. Next successful run retries naturally.
      this.logger.warn(`[heartbeat] ${job} ping failed or timed out (${HEARTBEAT_TIMEOUT_MS}ms cap)`);
      return false;
    }
  }
}
