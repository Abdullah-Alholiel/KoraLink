import { ConfigService } from '@nestjs/config';
import type { RedisClientType } from 'redis';
import { caching } from 'cache-manager';
import { redisInsStore } from 'cache-manager-redis-yet';

import {
  cacheStoreName,
  assertCacheStore,
  resolveCacheStore,
  type CacheStoreKind,
} from './cache-store';

/** Minimal ConfigService double: only key→value lookups. */
function cfg(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

describe('resolveCacheStore (t_00531d86)', () => {
  it('defaults to redis in prod-like runtimes (staging runs NODE_ENV=staging)', () => {
    expect(resolveCacheStore(cfg({ NODE_ENV: 'staging' }))).toBe('redis');
    expect(resolveCacheStore(cfg({ NODE_ENV: 'production' }))).toBe('redis');
  });

  it('defaults to memory outside prod-like runtimes (zero-config dev)', () => {
    expect(resolveCacheStore(cfg({ NODE_ENV: 'development' }))).toBe('memory');
    expect(resolveCacheStore(cfg({}))).toBe('memory');
  });

  it('explicit CACHE_STORE wins over the NODE_ENV derivation', () => {
    expect(
      resolveCacheStore(cfg({ NODE_ENV: 'production', CACHE_STORE: 'memory' })),
    ).toBe('memory');
    expect(
      resolveCacheStore(cfg({ NODE_ENV: 'development', CACHE_STORE: 'redis' })),
    ).toBe('redis');
  });

  it('normalizes case/whitespace', () => {
    expect(resolveCacheStore(cfg({ CACHE_STORE: ' Redis ' }))).toBe(
      'redis' as CacheStoreKind,
    );
    expect(resolveCacheStore(cfg({ CACHE_STORE: 'MEMORY' }))).toBe(
      'memory' as CacheStoreKind,
    );
  });

  it('throws on a typo (silent fallthrough is the bug class here)', () => {
    expect(() => resolveCacheStore(cfg({ CACHE_STORE: 'memcache' }))).toThrow(
      /CACHE_STORE=memcache is invalid/,
    );
  });
});

describe('cacheStoreName (t_00531d86)', () => {
  it('reads store.name off a redis-backed cache', () => {
    expect(cacheStoreName({ store: { name: 'redis' } })).toBe('redis');
  });

  it('reports unknown for the v5 memory store (it has no name)', () => {
    expect(cacheStoreName({ store: {} })).toBe('unknown');
    expect(cacheStoreName({ store: null })).toBe('unknown');
    expect(cacheStoreName(null)).toBe('unknown');
    expect(cacheStoreName(undefined)).toBe('unknown');
  });
});

describe('cache-store TTL contract (t_00531d86)', () => {
  // Pins THE silent-bug class this card fixes, at the unit level: the OTP
  // store's cache.set TTLs are MILLISECONDS (5min codes, 60s cooldown, 15min
  // lockout). cache-manager-redis-yet converts ms → { PX } (pset) exactly.
  // (The previously-declared cache-manager-redis-store@3 would have treated
  // them as SECONDS — 5-day OTP keys — while every jest suite stayed green.)
  it('cache.set(300000ms) reaches redis as PX=300000 (milliseconds)', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fake = {
      get: async () => null,
      // assertCacheStore detection reads this store.name via the wrapping cache
      // (not the client) — but keep the shape honest anyway.
      set: async (_key: string, _value: string, options?: unknown) => {
        calls.push(options as Record<string, unknown>);
      },
      del: async () => undefined,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      flushDb: async () => undefined,
      keys: async () => [] as string[],
    } as unknown as RedisClientType;

    const store = redisInsStore(fake);
    const cache = await caching(store);
    expect(cacheStoreName(cache)).toBe('redis');

    await cache.set('otp:+966500000001', '123456', 300_000);
    expect(calls[0]).toEqual({ PX: 300_000 });

    // No TTL → plain SET (no accidental persistence for default-ttl writes).
    await cache.set('warmup-key', 1);
    expect(calls[1]).toBeUndefined();
  });
});

describe('assertCacheStore (t_00531d86)', () => {
  it('throws when a prod-like runtime boots with a non-redis store', () => {
    const config = cfg({ NODE_ENV: 'staging' });
    expect(() => assertCacheStore({ store: {} }, config)).toThrow(
      /Cache store is 'unknown' in a production-like runtime/,
    );
    expect(() => assertCacheStore(null, config)).toThrow(
      /production-like runtime/,
    );
    expect(() =>
      assertCacheStore({ store: { name: 'memory' } }, config),
    ).toThrow(/production-like runtime/);
  });

  it('throws in production too (NODE_ENV=production)', () => {
    expect(() =>
      assertCacheStore({ store: {} }, cfg({ NODE_ENV: 'production' })),
    ).toThrow(/OTP codes, cooldowns, and lockout counters would be process-local/);
  });

  it('passes when the redis store is live in a prod-like runtime', () => {
    expect(() =>
      assertCacheStore(
        { store: { name: 'redis' } },
        cfg({ NODE_ENV: 'staging' }),
      ),
    ).not.toThrow();
  });

  it('is a no-op outside prod-like runtimes (dev keeps the memory store)', () => {
    expect(() =>
      assertCacheStore({ store: {} }, cfg({ NODE_ENV: 'development' })),
    ).not.toThrow();
  });
});
