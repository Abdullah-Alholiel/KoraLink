import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { TurnstileService } from '../../common/captcha/turnstile.service';
import { UnifonicService } from '../auth/unifonic.service';
import { isProdLike } from '../../common/utils/env-flags';
import { ReadinessService } from './readiness.service';

// D-20261121-01 (run #221): build identity must survive the Coolify cutover.
// Render injects RENDER_GIT_COMMIT, Coolify/Docker builds carry GIT_SHA (the
// Dockerfile ARG), other PaaS images use SOURCE_COMMIT. First set wins; an
// empty string never satisfies (empty = absent for identity purposes) so a
// half-configured platform falls through to the next variable instead of
// shipping an empty commit stamp that release-verify would treat as truth.
// t_21195f09: implementation moved to common/utils/build-identity.ts (main.ts
// stamps the SAME commit into the Sentry release); re-exported here so every
// existing import path keeps working.
export { resolveBuildCommit } from '../../common/utils/build-identity';

/** t_73b5b0dd: phone-channel availability advertised to the PWA login. */
export interface SmsStatus {
  enabled: boolean;
}

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly turnstile: TurnstileService,
    private readonly unifonic: UnifonicService,
    private readonly config: ConfigService,
    private readonly readiness: ReadinessService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Liveness probe for container orchestration' })
  check() {
    const commit = resolveBuildCommitLocal();
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      // D-20261119-03 (run #217): git SHA this build was created from.
      // Absent everywhere the field is omitted so release-verify can
      // distinguish "mismatch" from "unknown build" and FAIL a rolled-back
      // deploy (run #216: probes stayed 200 while prod served a stale build
      // for weeks).
      ...(commit ? { commit } : {}),
      // F1 (run #212): PWA enablement signal — the login widget mounts ONLY
      // when the server actually arms + keys Turnstile. No env bake needed.
      turnstile: this.turnstile.getStatus(),
      // t_73b5b0dd (owner P1, 2026-12-02): can a phone login code actually be
      // DELIVERED in this environment? Same decision the send path already
      // makes — a provider App SID configured, OR a non-prod-like env where
      // UnifonicService's log-only fallback still accepts codes. Prod-like
      // with no SID (today's prod) → false, so the PWA login opens on Email
      // instead of a dead phone tab. Deliberately coarse: no provider name,
      // no ids, no secrets in this payload.
      sms: {
        enabled: this.unifonic.isConfigured() || !isProdLike(this.config),
      } satisfies SmsStatus,
    };
  }

  /**
   * t_21195f09 (owner P1 observability): READINESS — can this instance reach
   * the database right now? Runs SELECT 1 under a 2 s wall clock; 503 with a
   * coarse body when it cannot. Outside monitors (Healthchecks/Uptime Kuma)
   * alert on this the moment the DB path dies — liveness stays 200 the whole
   * time. No secrets, no row data, no error text in the body.
   *
   * PR-Agent r1 (t_21195f09): NOT @SkipThrottle — an unauthenticated endpoint
   * that fires DB queries must not be floodable past the global limiter
   * (60 req/min/IP from app.module). The class-level @SkipThrottle keeps
   * /health itself exempt (it touches no DB); this route deliberately opts
   * back IN. Legit monitors poll far below the limit; a flood eats 429s
   * instead of pool capacity.
   */
  @Get('ready')
  @ApiOperation({
    summary: 'Readiness probe — database reachability (503 when unreachable)',
  })
  async ready(@Res() res: Response): Promise<void> {
    const result = await this.readiness.checkDatabase();
    if (result.ok) {
      res.status(HttpStatus.OK).json({ status: 'ok', db: 'ok' });
      return;
    }
    res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
      status: 'unavailable',
      db: result.detail ?? 'unreachable',
    });
  }
}

// Local alias: the class body uses the re-exported helper. Import form keeps
// the module's public surface unchanged while satisfying the linter's import
// ordering (the re-export above stays first, mirroring the original file).
import { resolveBuildCommit as resolveBuildCommitLocal } from '../../common/utils/build-identity';
