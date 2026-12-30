import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { MatchesScheduler } from './matches.scheduler';
import { HeartbeatService } from '../../common/observability/heartbeat.service';
import type { MatchesService } from './matches.service';

jest.mock('@sentry/node', () => ({
  captureException: jest.fn(),
}));

/**
 * P2-125: every MatchesScheduler cron catch block must report to Sentry
 * (scoped tag) in addition to the existing logger.error — a stalled
 * scheduler (process alive, ticks failing) must not be invisible.
 */
describe('MatchesScheduler Sentry observability (P2-125)', () => {
  const err = new Error('db down');
  const matchesService = {
    autoCompletePastMatches: jest.fn().mockRejectedValue(err),
    finalizePomVoting: jest.fn().mockRejectedValue(err),
    sendMatchStartReminders: jest.fn().mockRejectedValue(err),
    checkMinPlayers: jest.fn().mockRejectedValue(err),
  } as unknown as MatchesService;
  // t_21195f09: the heartbeat double must be a no-op AND a canary — a
  // failing tick must never fire a heartbeat (the missed check-in IS the
  // alert), so if a refactor ever pings on failure this suite fails.
  const heartbeat = {
    fire: jest.fn().mockResolvedValue(false),
  } as unknown as HeartbeatService;

  let scheduler: MatchesScheduler;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    scheduler = new MatchesScheduler(matchesService, heartbeat);
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  const cases: Array<[string, (s: MatchesScheduler) => Promise<void>, string]> = [
    ['handleAutoComplete', (s) => s.handleAutoComplete(), 'matches.scheduler.auto-complete'],
    ['handlePomFinalize', (s) => s.handlePomFinalize(), 'matches.scheduler.pom-finalize'],
    ['handleReminders', (s) => s.handleReminders(), 'matches.scheduler.reminders'],
    ['handleMinPlayers', (s) => s.handleMinPlayers(), 'matches.scheduler.min-players'],
  ];

  it.each(cases)('%s captures to Sentry with scope and keeps logger.error', async (_name, run, scope) => {
    await expect(run(scheduler)).resolves.toBeUndefined();
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(err, { tags: { scope } });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toContain('db down');
    // t_21195f09: a failing tick must never fire a heartbeat — the outside
    // monitor's silence is the alert; a ping here would mask the outage.
    expect(heartbeat.fire).not.toHaveBeenCalled();
  });
});
