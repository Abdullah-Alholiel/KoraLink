import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { MatchesService } from './matches.service';
import { HeartbeatService } from '../../common/observability/heartbeat.service';

/**
 * P1-1 time-based jobs. All jobs are idempotent (WHERE-guarded in the service
 * methods), so overlapping ticks / restarts are safe.
 *
 * - Every 5 min: auto-complete past matches (closes the "gap until restart").
 * - Every 5 min: finalize POTM voting whose 24h window has closed.
 * - Every 15 min: "match starting soon" push reminders.
 * - Every 10 min: min-players underfill checks.
 *
 * t_21195f09 (owner P1 observability): the two jobs on the outside-monitor
 * rotation (auto-complete, POTM finalize) report one heartbeat after each
 * SUCCESSFUL run when their HEARTBEAT_URL_* env is set — an outside monitor
 * (Healthchecks.io / Uptime Kuma push) alerts on the silence. Unset = no-op;
 * a failing tick never pings (the missed check-in IS the alert). The other
 * two crons stay heartbeat-less by design: reminders (15 min) and min-players
 * (10 min) are user-visible by effect — a stalled one surfaces through the
 * same Sentry captures (P2-125) instead of a second monitor surface.
 */
@Injectable()
export class MatchesScheduler {
  private readonly logger = new Logger(MatchesScheduler.name);

  constructor(
    private readonly matchesService: MatchesService,
    private readonly heartbeat: HeartbeatService,
  ) {}

  @Cron('*/5 * * * *', { name: 'auto-complete-past-matches' })
  async handleAutoComplete(): Promise<void> {
    try {
      const { completed, cancelled } =
        await this.matchesService.autoCompletePastMatches();
      if (completed > 0) {
        this.logger.log(`Auto-completed ${completed} past match(es) → Completed`);
      }
      if (cancelled > 0) {
        this.logger.log(
          `Overdue underfill net cancelled ${cancelled} past match(es) → Cancelled`,
        );
      }
      await this.heartbeat.fire('MATCH_AUTOCOMPLETE');
    } catch (err) {
      this.logger.error(`autoCompletePastMatches tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'matches.scheduler.auto-complete' } });
    }
  }

  @Cron('*/5 * * * *', { name: 'finalize-pom-voting' })
  async handlePomFinalize(): Promise<void> {
    try {
      await this.matchesService.finalizePomVoting();
      await this.heartbeat.fire('POTM_FINALIZE');
    } catch (err) {
      this.logger.error(`finalizePomVoting tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'matches.scheduler.pom-finalize' } });
    }
  }

  @Cron('*/15 * * * *', { name: 'match-start-reminders' })
  async handleReminders(): Promise<void> {
    try {
      await this.matchesService.sendMatchStartReminders();
    } catch (err) {
      this.logger.error(`sendMatchStartReminders tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'matches.scheduler.reminders' } });
    }
  }

  @Cron('*/10 * * * *', { name: 'check-min-players' })
  async handleMinPlayers(): Promise<void> {
    try {
      await this.matchesService.checkMinPlayers();
    } catch (err) {
      this.logger.error(`checkMinPlayers tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'matches.scheduler.min-players' } });
    }
  }
}
