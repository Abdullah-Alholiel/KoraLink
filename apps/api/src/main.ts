import { NestFactory, HttpAdapterHost } from '@nestjs/core';
import { HttpException, HttpStatus, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import * as Sentry from '@sentry/node';
import helmet from 'helmet';
import * as cookieParser from 'cookie-parser';
import * as compression from 'compression';

import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { assertBootstrapSecrets } from './common/security/bootstrap-secrets';
import { resolveTrustProxyConfig } from './common/security/trust-proxy';
import {
  corsDenyMessage,
  isSentryDroppedCorsProbe,
  originAllowed,
} from './common/utils/cors-origin';
import { RedisIoAdapter } from './modules/gateway/redis-io.adapter';
import { assertEnvFlags, isSwaggerEnabled } from './common/utils/env-flags';
import { assertEmailDelivery } from './common/security/email-delivery';
import { assertMoyasarLiveKeySafety } from './common/moyasar/moyasar.client';
import {
  assertCacheStore,
  cacheStoreName,
} from './common/security/cache-store';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { resolveBuildCommit } from './common/utils/build-identity';

async function bootstrap(): Promise<void> {
  // F2 (run #223): buffer the raw request body so the Moyasar webhook
  // controller can parse the EXACT bytes Moyasar sent (secret-echo auth reads
  // the body; the parsed-object fallback stays for environments/specs without
  // rawBody). No behavior change for JSON-only API consumers.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });

  // ── Structured JSON logger (OCI-ready) ──────────────────────────────────
  app.useLogger(app.get(Logger));

  const configService = app.get(ConfigService);

  // ── P0-3: refuse to boot with placeholder/weak auth secrets ─────────────
  // Throws BEFORE app.listen so a misconfigured .env can never serve traffic
  // with a forgeable JWT/cookie secret. See common/security/bootstrap-secrets.ts.
  assertBootstrapSecrets({
    jwtSecret: configService.get<string>('JWT_SECRET'),
    cookieSecret: configService.get<string>('COOKIE_SECRET'),
    nodeEnv: configService.get<string>('NODE_ENV', 'development'),
  });

  // ── P1-72: refuse to boot on invalid security-posture flags ─────────────
  // Same fail-loud posture: a typo'd COOKIE_SECURE/SWAGGER_ENABLED value, or
  // COOKIE_SECURE=false in production (P2-241 invariant), kills the boot
  // instead of silently serving insecure defaults.
  assertEnvFlags(configService);

  // ── D-20261119-02 (run #218): refuse to boot in a prod-like runtime when
  // transactional email cannot actually deliver — an unset provider or key
  // means OTP emails silently send nothing (user-facing auth outage).
  // Prod-like = production OR staging (delivery fail-closed posture,
  // env-flags.ts); local dev keeps the log-only dev mode.
  assertEmailDelivery(configService);

  // ── D-20261127-02: refuse to boot in ANY environment with a LIVE Moyasar
  // secret key unless MOYASAR_LIVE_ALLOWED=true — going live is a deliberate
  // owner flip, never an accidental env paste. NODE_ENV-independent on
  // purpose (PR-Agent r2): the guard must not depend on the very env var it
  // protects against mis-setting. Secret value is never logged.
  assertMoyasarLiveKeySafety((k) => configService.get<string>(k));

  // ── t_00531d86: refuse to boot in a prod-like runtime when the OTP/cache
  // store is not actually redis. The OLD code asked cache-manager v5 for
  // store:'redis' (a v4 concept) — it silently fell back to memory: every
  // restart wiped live OTP codes + lockout counters, and multi-node would
  // break OTP outright. This guard sits AFTER the module graph is up, so it
  // inspects the live CACHE_MANAGER provider — the silent-fallback class
  // this card fixes can never return quietly.
  const cacheManager = app.get<Cache>(CACHE_MANAGER);
  assertCacheStore(cacheManager, configService);
  // Honest boot log (replaces the old unconditional "OTP store backed by
  // in-memory cache-manager." lie in AuthService's constructor) — the
  // acceptance probe for this card greps the journal for this line.
  app
    .get(Logger)
    .log(`OTP store backed by '${cacheStoreName(cacheManager)}' cache store.`);

  const playerUrls = configService
    .get<string>('PLAYER_URL', 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const adminUrls = configService
    .get<string>('ADMIN_URL', 'http://localhost:3002')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const port = configService.get<number>('PORT', 3001);
  const cookieSecret = configService.get<string>('COOKIE_SECRET', 'change-me');

  // ── Trust proxy (audit run-1 api-auth:per-ip-cap-proxy-trust, run #105) ────
  // Without it, req.ip = the ingress proxy's address: the per-IP OTP caps
  // (50/day daily cap + 3/min send-otp throttle) collapse into ONE shared
  // bucket behind the proxy and admin audit logs record the proxy IP. Opt-in
  // via TRUST_PROXY (unset = current behavior; '1' = single ingress hop;
  // 'true' = full XFF chain). Boot-fails on garbage per P0-3 doctrine.
  // See common/security/trust-proxy.ts. INestApplication does not expose
  // Express `set` — go through the underlying adapter instance.
  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', resolveTrustProxyConfig(configService.get<string>('TRUST_PROXY')));

  // ── Sentry error tracking (env-gated — no-op without SENTRY_DSN) ────────
  const sentryDsn = configService.get<string>('SENTRY_DSN', '');
  if (sentryDsn) {
    // t_21195f09 (owner P1 observability): stamp the release with the SAME
    // build identity /health serves (resolveBuildCommit — RENDER_GIT_COMMIT /
    // SOURCE_COMMIT / GIT_SHA, first set wins). Without it Sentry groups
    // every deploy under one un-versioned release: no per-deploy triage, no
    // regression tracking, no source-map matching. Bare local boots without
    // a commit simply omit the field (SDK default applies).
    const release = resolveBuildCommit();
    Sentry.init({
      dsn: sentryDsn,
      environment: configService.get('NODE_ENV', 'development'),
      tracesSampleRate: 0.1,
      ...(release ? { release } : {}),
      beforeSend(event) {
        // P2-110 (run #137): CORS probe denials are classified at deny time
        // (cors-origin.ts isProbeShapedOrigin → `CORS_PROBE_BLOCKED:` message)
        // and dropped HERE — Sentry's express instrumentation captures the
        // HttpException before the AllExceptionsFilter's >=500 rule, so
        // ignoreErrors is inert for these (proven empirically against
        // @sentry/node 10.70: both Glob and RegExp ignoreErrors forms let the
        // event through; beforeSend → null drops exactly the classified event).
        // Verified live: recording-transport probe = 1 of 2 events sent.
        const excVal = event?.exception?.values?.[0]?.value;
        if (isSentryDroppedCorsProbe(excVal)) {
          return null;
        }
        // Strip PII before it leaves the box. `sendDefaultPii` is false, but
        // headers (Authorization) and body data (phone) can still leak.
        const req = event.request;
        if (req) {
          if (req.headers) {
            delete req.headers['authorization'];
            delete req.headers['cookie'];
          }
          if (req.data && typeof req.data === 'object') {
            delete (req.data as Record<string, unknown>)['phone'];
          }
        }
        return event;
      },
    });
  }

  // ── Global exception filter (Sentry + Pino correlation, Nest error shape) ──
  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost)));

  // ── Security middleware ──────────────────────────────────────────────────
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cookieParser(cookieSecret));

  // ── Response compression (gzip) — cuts JSON payload ~80% ────────────────
  // App-level because KoraLink is served directly by Node (systemd), not behind
  // a reverse proxy. The `compression` middleware skips SSE/WebSocket and
  // already-encoded responses, so realtime + static flows are unaffected.
  app.use(compression());

  // ── CORS — HttpOnly cookies require credentials: true ───────────────────
  // Strict allowlist from PLAYER_URL/ADMIN_URL (comma-separated origins are
  // supported). Non-browser requests (no Origin header — curl, health checks,
  // native apps) pass through; every browser origin must be explicitly listed.
  // Never widen this with a NODE_ENV check — an attacker on the same Tailscale
  // network with a misconfigured .env (NODE_ENV unset) would then be able to
  // make credentialed cross-origin requests from any origin.
  // P2-201 (run #131): origins normalized (trailing-slash env misconfigs no
  // longer 500 every cross-origin call) and denials throw an HttpException
  // with status 403 — a bare Error reached the filter as an unclassified
  // exception and rendered a misleading 500 for what is a policy refusal.
  // The deny MUST stay a thrown error: `callback(null, false)` makes the cors
  // middleware `next()` WITHOUT CORS headers, letting the request execute
  // routes (side effects!) while only the browser hides the response.
  const allowedOrigins = [...playerUrls, ...adminUrls];
  app.enableCors({
    origin: (origin, callback) => {
      if (originAllowed(origin, allowedOrigins)) {
        return callback(null, true);
      }
      // P2-110 (run #137): denied origins are CLASSIFIED, not silenced. Probe-
      // shaped origins (RFC 2606 reserved TLDs, known scanner payload hosts)
      // get a `CORS_PROBE_BLOCKED:` message that main.ts's Sentry beforeSend
      // drops — scanner noise (130 events/24h) stops burying real errors. Any
      // OTHER denied origin keeps the original message and STILL captures: a
      // denied infra-shaped origin (Tailscale IP, LAN host, real domain) is a
      // deployment misconfiguration worth a Sentry event. The deny MUST keep
      // throwing either way (P2-201): `callback(null, false)` would let the
      // request execute routes (side effects!) while only the browser hides
      // the response.
      callback(new HttpException(corsDenyMessage(origin), HttpStatus.FORBIDDEN));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept', 'Authorization'],
  });

  // ── Global validation pipe ───────────────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // ── API prefix ───────────────────────────────────────────────────────────
  app.setGlobalPrefix('api/v1');

  // ── Root /health alias (bypasses the /api/v1 prefix) ─────────────────────
  // Probes (Coolify/Traefik/uptime monitors) that hit GET /health instead of
  // the prefixed GET /api/v1/health would otherwise 404. Mirror the liveness
  // response so any prober gets 200 regardless of which path it uses.
  app.getHttpAdapter().get('/health', (_req: unknown, res: { json: (b: unknown) => void }) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // ── Swagger (Cookie-Auth configured) — DEV/staging ONLY by default ────────
  // Security audit run-1 (fingerprint: api-auth:swagger-unconditional-exposure)
  // + P1-72 (Strix run-#183 MEDIUM, run #188): the gate is the EXPLICIT
  // SWAGGER_ENABLED flag when set; unset keeps the legacy NODE_ENV derivation
  // (everything except a literal production is dev/staging tooling). Prod
  // staging posture: SWAGGER_ENABLED=false returns 404 on /api/docs.
  if (isSwaggerEnabled(configService)) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('KoraLink API')
      .setDescription(
        'Hyper-local sports matchmaking platform — Saudi Arabia.\n\n' +
          'Authentication uses **HttpOnly cookies** (no JWT in response body). ' +
          'Call `POST /api/v1/auth/verify-otp` to receive the `access_token` cookie.',
      )
      .setVersion('1.0')
      .addCookieAuth('access_token')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: { withCredentials: true },
    });
  }

  // ── Socket.IO Redis adapter (env-gated — in-memory unless WS_REDIS_ADAPTER=true) ──
  // Reuses the same Redis as CacheModule/Bull (REDIS_HOST/PORT/PASSWORD). Opt-in so
  // dev stays on the in-memory adapter with zero config.
  if (configService.get<string>('WS_REDIS_ADAPTER', 'false') === 'true') {
    const ioAdapter = new RedisIoAdapter(app);
    await ioAdapter.connectToRedis(
      configService.get<string>('REDIS_HOST', 'localhost'),
      configService.get<number>('REDIS_PORT', 6379),
      configService.get<string>('REDIS_PASSWORD', ''),
    );
    app.useWebSocketAdapter(ioAdapter);
  }

  // ── Graceful shutdown — drains HTTP + Socket.IO on SIGTERM (systemd restart) ──
  app.enableShutdownHooks();

  await app.listen(port);
}

bootstrap();
