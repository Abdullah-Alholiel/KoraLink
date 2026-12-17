import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import {
  CacheModule,
  CacheModuleOptions,
  CACHE_MANAGER,
} from '@nestjs/cache-manager';
import {
  Injectable,
  Inject,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { redisStore } from 'cache-manager-redis-yet';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';

import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { MatchesModule } from './modules/matches/matches.module';
import { UsersModule } from './modules/users/users.module';
import { VenuesModule } from './modules/venues/venues.module';
import { PitchesModule } from './modules/pitches/pitches.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { GatewayModule } from './modules/gateway/gateway.module';
import { HealthModule } from './modules/health/health.module';
import { ActivitiesModule } from './modules/activities/activities.module';
import { FollowsModule } from './modules/follows/follows.module';
import { ConversationsModule } from './modules/conversations/conversations.module';
import { AdminModule } from './modules/admin/admin.module';
import { PartnerModule } from './modules/partner/partner.module';
import { SettingsModule } from './modules/settings/settings.module';
import { ReportsModule } from './modules/reports/reports.module';
import { StorageModule } from './common/storage/storage.module';
import { MediaModule } from './modules/media/media.module';

/**
 * t_00531d86: releases the cache store's redis connection on process
 * shutdown (SIGTERM → app.close(), wired by main.ts's enableShutdownHooks).
 * Without this, the open redis socket keeps the event loop alive and every
 * systemd restart waits out the full stop-timeout before the new process
 * can bind. The memory store (dev default) has no client — guarded no-op.
 */
@Injectable()
export class CacheShutdownHook implements OnApplicationShutdown {
  private readonly logger = new Logger(CacheShutdownHook.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async onApplicationShutdown(): Promise<void> {
    const client = (
      this.cache.store as unknown as {
        client?: { quit?: () => Promise<unknown>; isConnected?: () => boolean };
      }
    ).client;
    if (client && typeof client.quit === 'function') {
      try {
        await client.quit();
        this.logger.log('Cache redis client closed.');
      } catch (err) {
        this.logger.warn(
          `Cache redis client close failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }
}

@Module({
  providers: [
    // t_00531d86: quit the cache store's redis client on shutdown — an open
    // socket keeps the event loop alive through SIGTERM and every systemd
    // restart would ride out the full stop-timeout instead of exiting fast.
    // No-op (guard) when the store is the memory store (no client).
    CacheShutdownHook,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
  imports: [
    // ── Scheduling (P1-1: match auto-complete, POTM finalize, reminders) ──
    ScheduleModule.forRoot(),

    // ── Config ──────────────────────────────────────────────────────────
    ConfigModule.forRoot({ isGlobal: true }),

    // ── Structured logging (Pino / OCI-ready JSON) ──────────────────────
    LoggerModule.forRootAsync({
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get('NODE_ENV') === 'production' ? 'info' : 'debug',
          genReqId: (req, res) => {
            const id = randomUUID();
            res.setHeader('X-Request-Id', id);
            return id;
          },
          redact: ['req.headers.authorization', 'req.headers.cookie'],
          transport:
            config.get('NODE_ENV') !== 'production'
              ? { target: 'pino-pretty', options: { colorize: true } }
              : undefined,
        },
      }),
      inject: [ConfigService],
    }),

    // ── Rate limiting ────────────────────────────────────────────────────
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{ ttl: 60_000, limit: 60 }],
      }),
    }),

    // ── Redis cache ──────────────────────────────────────────────────────
    // t_00531d86 (P2): the old `store: 'redis'` STRING was a cache-manager
    // v4 concept — v5 silently ignored it and served OTP codes from the
    // IN-MEMORY store (restart wiped live codes; multi-node breaks OTP).
    // v5 wants a store factory; cache-manager-redis-yet is the v5-native
    // store ({ PX: ms } TTLs — milliseconds, matching every cache.set caller
    // in this codebase). Redis being unreachable now FAILS boot (the factory
    // throws) — the silent in-memory fallback was the bug.
    CacheModule.registerAsync({
      isGlobal: true,
      useFactory: async (
        config: ConfigService,
      ): Promise<CacheModuleOptions> => {
        const { resolveCacheStore } = await import(
          './common/security/cache-store'
        );
        const kind = resolveCacheStore(config);
        if (kind === 'redis') {
          const password = config.get('REDIS_PASSWORD', '');
          const store = await redisStore({
            // Discrete socket + password fields (NOT a redis:// URL): a
            // base64-ish ('+'/'=' chars) redis password gets mangled by the
            // URL parser → WRONGPASS even when encodeURIComponent is
            // applied. Verified live 2026-12-02 (redis-auth-matrix.mjs):
            // URL forms fail, socket+password gives PONG. True for every
            // redis backend (staging `koralink-staging-redis`, prod
            // `koralink-prod-redis`) — the old borrowing of Coolify's
            // platform redis is gone since 2026-12-17 (t_87370e45): no
            // coolify* container is ever an app dependency.
            socket: {
              host: config.get('REDIS_HOST', 'localhost'),
              port: config.get<number>('REDIS_PORT', 6379),
              // Long-lived client across transient blips (retry forever,
              // capped 5s backoff — boot already gated success, runtime
              // outages must heal); a boot-time outage still throws promptly
              // (5s connect cap) instead of hanging the factory forever
              // (same posture as the WS Redis adapter).
              reconnectStrategy: (retries) =>
                Math.min(500 * Math.max(1, retries), 5_000),
              connectTimeout: 5_000,
            },
            password: password || undefined,
          });
          return { store, ttl: 60_000 };
        }
        return {
          store: (await import('cache-manager')).memoryStore(),
          ttl: 60_000,
        };
      },
      inject: [ConfigService],
    }),

    // ── Feature modules ──────────────────────────────────────────────────
    DatabaseModule,
    // P1-38 (run #170): object storage + media routes. Storage first (global).
    StorageModule,
    MediaModule,
    AuthModule,
    MatchesModule,
    UsersModule,
    VenuesModule,
    PitchesModule,
    WalletModule,
    NotificationsModule,
    GatewayModule,
    HealthModule,
    ActivitiesModule,
    FollowsModule,
    ConversationsModule,
    AdminModule,
    PartnerModule,
    SettingsModule,
    ReportsModule,
  ],
})
export class AppModule {}
