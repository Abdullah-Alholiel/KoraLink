import { Injectable } from '@nestjs/common';
import { Inject } from '@nestjs/common';
// VALUE import, not `import type`: DI tokens come from design:paramtypes —
// a type-only import erases the token and Nest boot-fails (heartbeat.service
// trap, same family). The DB token arrives via @Inject('DB_CONNECTION').
import { ConfigService } from '@nestjs/config';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { sql } from 'drizzle-orm';
import * as schema from '../../database/schema';

/**
 * t_21195f09 (owner P1 observability): readiness probe backing service.
 *
 * `GET /api/v1/health/ready` must answer the question liveness cannot:
 * can this instance actually REACH the database right now? A wedged pool,
 * a Neon cold start, or a dead DB upstream all keep the process "alive" —
 * the outside monitor needs a 503 to alert on.
 *
 * - Runs `SELECT 1` raced against a 2 s wall clock (postgres-js has no
 *   per-query timeout; the race IS the timeout).
 * - No secrets, no row data, no error text in the response body — only the
 *   coarse `{ status, db }` shape. The real error goes to the Pino log.
 * - Never throws: a failure is a classified 503 answer, not a 500 (an
 *   unhandled crash here would make the probe itself the outage).
 */
export const READINESS_QUERY_TIMEOUT_MS = 2_000;

export interface ReadinessResult {
  ok: boolean;
  /** Coarse classifier — safe for the response body ('timeout' | 'unreachable'). */
  detail?: 'timeout' | 'unreachable';
}

@Injectable()
export class ReadinessService {
  constructor(
    @Inject('DB_CONNECTION') private readonly db: PostgresJsDatabase<typeof schema>,
    private readonly config: ConfigService,
  ) {}

  async checkDatabase(): Promise<ReadinessResult> {
    const raw = this.config.get<string>('HEALTH_READY_TIMEOUT_MS');
    const parsed = Number.parseInt(raw ?? '', 10);
    const timeoutMs = Number.isFinite(parsed) && parsed > 0 ? parsed : READINESS_QUERY_TIMEOUT_MS;
    try {
      await Promise.race([
        this.db.execute(sql`SELECT 1`),
        new Promise<never>((_, reject) => {
          const t = setTimeout(() => reject(new Error('READINESS_TIMEOUT')), timeoutMs);
          // Jest runs the timer under its own handle management; unref keeps
          // a pending probe from holding the process open.
          (t as unknown as { unref?: () => void }).unref?.();
        }),
      ]);
      return { ok: true };
    } catch (err) {
      const detail =
        err instanceof Error && err.message === 'READINESS_TIMEOUT' ? 'timeout' : 'unreachable';
      return { ok: false, detail };
    }
  }
}
