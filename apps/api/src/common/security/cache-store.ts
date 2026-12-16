import { ConfigService } from '@nestjs/config';

import { isProdLike } from '../utils/env-flags';

// ─────────────────────────────────────────────────────────────────────────────
// t_00531d86 (P2, 2026-12-02): the OTP store silently ran IN-MEMORY despite
// `store: 'redis'` in CacheModule.registerAsync. Root cause: the `'redis'`
// STRING is a cache-manager v4 concept — v5 only honors a store object or a
// factory function, so the string was silently ignored and the default memory
// store served every OTP code, cooldown, daily cap, and fail-lockout counter.
// Restart wiped live codes; a second API node would never see the first
// node's codes. The boot log even claimed the opposite ("OTP store backed by
// in-memory cache-manager" was logged unconditionally — deleted with this
// change).
//
// Posture (mirrors email-delivery.ts / env-flags.ts):
//  - Selection via the EXPLICIT CACHE_STORE flag (house explicit-flag
//    doctrine, env-flags.ts header): unset → prod-like runtimes default to
//    redis, local dev defaults to memory (zero-config dev stays working).
//  - Fail LOUD at boot when a prod-like runtime's store is not redis —
//    OTP delivery is not a "laptop-tolerable" behavior on the public staging
//    funnel (:10000/:8443) or prod.
//  - Fail LOUD when Redis is unreachable at boot — a typo'd REDIS_HOST must
//    never degrade into the silent in-memory fallback this card fixes.
//  - A unit spec (cache-store.spec.ts) pins selection + the prod-like guard.
// ─────────────────────────────────────────────────────────────────────────────

export type CacheStoreKind = 'redis' | 'memory';

/**
 * Resolve the cache store kind from env. Explicit `CACHE_STORE` wins
 * (`redis` | `memory`, case-insensitive); unset derives from the runtime:
 * prod-like (production | staging) → redis, local dev → memory.
 * Throws on a typo'd value — silent fallthrough is the bug class here.
 */
export function resolveCacheStore(config: ConfigService): CacheStoreKind {
  const raw = config.get<string | undefined>('CACHE_STORE');
  if (raw === undefined || raw.trim() === '') {
    return isProdLike(config) ? 'redis' : 'memory';
  }
  const value = raw.trim().toLowerCase();
  if (value !== 'redis' && value !== 'memory') {
    throw new Error(
      `CACHE_STORE=${raw} is invalid — allowed values: redis | memory (or unset for the NODE_ENV-derived default)`,
    );
  }
  return value;
}

/**
 * Best-effort store-shape detection off the live CACHE_MANAGER provider.
 * cache-manager v5 exposes `cache.store`; the redis stores carry
 * `store.name === 'redis'` (cache-manager-redis-yet and
 * cache-manager-redis-store both do), while the v5 built-in memory store has
 * no `name` at all — anything unrecognized reports 'unknown'.
 */
export function cacheStoreName(cache: unknown): string {
  const store = (cache as { store?: { name?: unknown } } | null | undefined)
    ?.store;
  const name = (store as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && name.length > 0 ? name : 'unknown';
}

/**
 * Boot guard: a prod-like runtime (production OR staging — the delivery
 * fail-closed posture from env-flags.ts) MUST run the redis store. Anything
 * else kills the boot: in-memory OTP codes are wiped by every restart,
 * reset on every deploy (attacker fail counters included), and break
 * multi-node outright (send on node A, verify on node B → always 401).
 * Call from main.ts AFTER the module graph is up (app.get(CACHE_MANAGER)),
 * alongside assertEmailDelivery.
 */
export function assertCacheStore(cache: unknown, config: ConfigService): void {
  if (!isProdLike(config)) return;
  const name = cacheStoreName(cache);
  if (name !== 'redis') {
    throw new Error(
      `Cache store is '${name}' in a production-like runtime — OTP codes, cooldowns, and lockout counters would be process-local (wiped on restart, broken multi-node). Fix REDIS_*/CACHE_STORE so the redis store loads, or run a non-prod NODE_ENV.`,
    );
  }
}
