// t_00531d86 preflight: prove the EXACT boot path against the real staging
// redis BEFORE touching the service — env trio → discrete socket+password
// (the app.module.ts connection shape) → redisStore() → store detection →
// OTP-shaped round-trip + TTL probe + restart marker.
// Run from apps/api: node --env-file=.env scripts/otp-redis-preflight.mjs
import { redisStore } from 'cache-manager-redis-yet';
import { caching } from 'cache-manager';

const env = (k, d) => process.env[k] ?? d;
const host = env('REDIS_HOST', 'localhost');
const port = Number(env('REDIS_PORT', '6379'));
const password = env('REDIS_PASSWORD', '');

console.log(`[preflight] target redis: ${host}:${port}`);

const store = await redisStore({
  socket: {
    host,
    port,
    reconnectStrategy: (retries) => Math.min(500 * Math.max(1, retries), 5000),
    connectTimeout: 5000,
  },
  password: password || undefined,
});
const cache = await caching(store);

const name = cache?.store?.name ?? 'unknown';
if (name !== 'redis') {
  console.error(`[preflight] FAIL: store name is '${name}', expected 'redis'`);
  process.exit(1);
}
console.log(`[preflight] ok: store name = '${name}'`);

// OTP-shaped round-trip: set with a 5-min TTL (ms), read back, delete.
const key = 'otp:preflight:t_00531d86';
await cache.set(key, '123456', 300_000);
const round = await cache.get(key);
if (round !== '123456') {
  console.error(`[preflight] FAIL: round-trip got ${round}`);
  process.exit(1);
}
console.log('[preflight] ok: OTP-shaped round-trip');

// TTL must come back as ~300 SECONDS on the server (PX 300000 ms) — this is
// the exact trap the removed cache-manager-redis-store@3 would have tripped
// (it would have stored ttl=300000 SECONDS ≈ 3.5 days).
const ttlSec = await store.client.ttl(key);
if (ttlSec < 295 || ttlSec > 300) {
  console.error(`[preflight] FAIL: server TTL ${ttlSec}s (expected ~300s)`);
  process.exit(1);
}
console.log(`[preflight] ok: server-side TTL ${ttlSec}s (ms→PX honored)`);

// Cross-process persistence: write a marker with a 10-min TTL; the
// post-restart probe re-reads it to prove values survive a service restart.
const marker = 'otp:preflight:restart-marker';
await cache.set(marker, new Date().toISOString(), 600_000);
console.log(`[preflight] ok: restart marker written (${marker})`);

await cache.del(key);
await store.client.quit();
console.log('[preflight] PASS');
