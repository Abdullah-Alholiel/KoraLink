import {
  Injectable,
  ConflictException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
  ForbiddenException,
  Logger,
  Inject,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { eq, inArray } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import { users } from '../../database/schema';
import { UnifonicService } from './unifonic.service';
import { OtpStoreService } from './otp-store.service';
import { CompleteProfileDto } from './dto/complete-profile.dto';
import { withTimestamp } from '../../common/utils/timestamp';
import {
  pickFreeHandle,
  pgUniqueViolationCode,
  slugifyHandle,
} from '../../common/utils/handle-suggest';
import { otpMatches } from '../../common/security/otp-compare';
import { isProdLike } from '../../common/utils/env-flags';
import { maskPhone } from '../../common/utils/pii-safe-logging';
import { randomInt } from 'node:crypto';

type DB = PostgresJsDatabase<typeof schema>;

/** Roles allowed per calling surface — hard product rule:
 *  the PWA is player-only, the ops console is staff-only. */
const SURFACE_ROLES: Record<'player' | 'ops', string[]> = {
  player: ['Player'],
  ops: ['Admin', 'VenueOwner'],
};

export function assertSurfaceRole(surface: 'player' | 'ops' | undefined, role: string): void {
  if (!surface) return; // legacy/internal calls without a surface
  if (!SURFACE_ROLES[surface].includes(role)) {
    throw new ForbiddenException(
      surface === 'player'
        ? {
            message: 'This account is not a player account. Use the ops console.',
            code: 'PLAYER_ROLE_REQUIRED',
          }
        : {
            message: 'This console is for admins and venue owners only. Players use the KoraLink app.',
            // t_5b44559a (admin prod login): stable machine code so the ops
            // console can render specific "no admin access" copy instead of
            // the generic auth bucket. Message text unchanged; the PWA
            // ignores unknown codes (code-first mapping, falls through by
            // status) so this is additive for every existing caller.
            code: 'OPS_ROLE_REQUIRED',
          },
    );
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly unifonic: UnifonicService,
    private readonly otpStore: OtpStoreService,
  ) {
    // The store-kind boot log MOVED to main.ts (t_00531d86): the old line
    // here logged "in-memory cache-manager." unconditionally — a lie once
    // the redis store actually loads. main.ts logs the DETECTED store name
    // next to assertCacheStore (the fail-loud guard for this exact class).
  }

  async sendOtp(phone: string, ip?: string): Promise<void> {
    // ── 2026-11-16 owner P0: fail CLOSED when SMS is not configured ──
    // Prod + empty UNIFONIC_APP_SID must NEVER fake success: the old path
    // upserted the user row, stored an OTP the user never received, and
    // returned 200 — "code sent" followed by an eternal wait. The service
    // throws 503 SMS_UNAVAILABLE; nothing is written (no user row, no OTP
    // entry, no counter) so the channel is cleanly retryable once SMS is
    // configured. Non-prod environments keep the log-only dev fallback.
    if (!this.unifonic.isConfigured() && isProdLike(this.config)) {
      this.logger.error('send-otp unavailable: SMS provider not configured (prod-like env)');
      throw new ServiceUnavailableException({
        message: 'SMS login is not available right now.',
        code: 'SMS_UNAVAILABLE',
      });
    }

    // ── Abuse protection: resend cooldown + per-phone daily + per-IP daily ──
    // P2-194: one cache read gates AND sizes the 429 — if the key's TTL
    // expires between a guard read and a second read, the old two-read shape
    // threw 429 with retryAfter: 0 (PR-Agent r2 MINOR). remaining > 0 ⟺ the
    // cooldown genuinely holds; an expired deadline falls through and the
    // send proceeds.
    const cooldownRemaining = await this.otpStore.getCooldownRemaining(phone);
    if (cooldownRemaining > 0) {
      this.logger.warn(`send-otp blocked (cooldown) for ${maskPhone(phone)} (retryAfter ${cooldownRemaining}s)`);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Please wait before requesting another code.',
          error: 'Too Many Requests',
          retryAfter: cooldownRemaining,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const dailyCount = await this.otpStore.getDailyCount(phone);
    if (dailyCount >= OtpStoreService.DAILY_CAP) {
      this.logger.warn(
        `send-otp blocked (daily cap ${dailyCount}/${OtpStoreService.DAILY_CAP}) for ${maskPhone(phone)}`,
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Daily SMS limit reached. Try again tomorrow.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // P2-19 (run #27): per-IP daily cap. A bot net rotating phones against
    // one source IP still drains the Unifonic budget without this gate.
    // The per-IP counter is independent of the per-phone counter — hitting
    // the per-IP cap blocks ALL phones from that IP, not just one.
    if (ip) {
      const ipDailyCount = await this.otpStore.getIpDailyCount(ip);
      if (ipDailyCount >= OtpStoreService.DAILY_IP_CAP) {
        this.logger.warn(
          `send-otp blocked (IP daily cap ${ipDailyCount}/${OtpStoreService.DAILY_IP_CAP}) from ${ip}`,
        );
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Daily SMS limit reached for this IP. Try again tomorrow.',
            error: 'Too Many Requests',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const code = this.generateOtp();

    // Upsert user record so the phone always exists before OTP is saved.
    await this.db
      .insert(users)
      .values(withTimestamp({ phone }))
      .onConflictDoNothing({ target: users.phone });

    // P0-6 (run #29): PDPL soft-delete. If the phone belongs to a deleted
    // account, BLOCK OTP dispatch. The user must restore first (the only
    // surface for that is the in-app banner on a still-valid session, or
    // a support-assisted restore if their JWT expired during the grace
    // window). Without this guard, an attacker who knows a deleted user's
    // phone could re-create them with the same phone (unique constraint
    // would block the upsert, but they'd be able to mint an OTP for the
    // row that exists). Also blocks a deactivated user from accidentally
    // resetting via re-login flow.
    const [existingUser] = await this.db
      .select({ id: users.id, deleted_at: users.deleted_at })
      .from(users)
      .where(eq(users.phone, phone))
      .limit(1);
    if (existingUser?.deleted_at) {
      this.logger.warn(
        `send-otp blocked (deleted_at IS NOT NULL) for phone ${maskPhone(phone)}`,
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.FORBIDDEN,
          message: 'Account scheduled for deletion.',
          error: 'Forbidden',
        },
        HttpStatus.FORBIDDEN,
      );
    }

    // Store OTP in Redis via cache-manager (5-minute TTL handled by store).
    await this.otpStore.setOtp(phone, code);
    await this.otpStore.setCooldown(phone);
    await this.otpStore.incrementDaily(phone);
    if (ip) {
      await this.otpStore.incrementIpDaily(ip);
    }

    await this.unifonic.sendSms(phone, `Your KoraLink code: ${code}`);
  }

  async verifyOtp(
    phone: string,
    code: string,
    surface?: 'player' | 'ops',
    termsVersion?: string,
  ): Promise<{ token: string; isNewUser: boolean }> {
    // Run-#53: the ENTIRE check-and-consume sequence runs under the per-phone
    // verify lock. Compare + delete are now atomic w.r.t. concurrent verifies
    // (cache-manager get/set is not atomic — one code can never mint two
    // sessions), while a WRONG code still leaves the stored OTP in place for
    // a genuine retry. The token mint below stays OUTSIDE the lock.
    await this.otpStore.withVerifyLock(phone, async () => {
      // ── Abuse protection: attempt lockout ──
      const failCount = await this.otpStore.getFailCount(phone);
      if (failCount >= OtpStoreService.FAIL_LIMIT) {
        // P2-198: machine-readable lockout countdown (same contract as the
        // P2-194 send-cooldown retryAfter). A missing/legacy deadline reports
        // 0 — the PWA falls back to the generic rate-limited copy.
        const retryAfter = await this.otpStore.getLockoutRemaining(phone);
        this.logger.warn(
          `verify-otp blocked (lockout after ${failCount} fails) for ${maskPhone(phone)} (retryAfter ${retryAfter}s)`,
        );
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Too many attempts. Try again later.',
            error: 'Too Many Requests',
            retryAfter,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const storedCode = await this.otpStore.getOtp(phone);

      if (!storedCode || !otpMatches(storedCode, code)) {
        await this.otpStore.incrementFail(phone);
        throw new UnauthorizedException('Invalid or expired OTP.');
      }

      await this.otpStore.deleteOtp(phone);
      await this.otpStore.resetFails(phone);
    });

    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.phone, phone))
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    // Moderation enforcement at login: a banned/suspended account must not be
    // able to mint a fresh 7-day JWT (the guard alone would just log them out,
    // which they could defeat by re-authenticating).
    // P1-47: stable machine codes for PWA classification (error-classify.ts).
    if (user.banned_at) {
      throw new ForbiddenException({
        message: 'Account banned.',
        code: 'ACCOUNT_BANNED',
      });
    }
    if (user.suspended_until && user.suspended_until.getTime() > Date.now()) {
      throw new ForbiddenException({
        // End instant rides in the message — the PWA blocked card shows the
        // exact date/time localized (what happened + when you're back).
        message: `Account suspended until ${user.suspended_until.toISOString()}.`,
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    // P0-6 (run #29): PDPL soft-delete. A deleted account must not be
    // able to mint a fresh 7-day JWT by re-authenticating — the only
    // escape is POST /users/me/restore. Throwing here blocks the token
    // mint at the source. (If the user has a still-valid JWT, the
    // jwt-cookie strategy already 401s on every guarded call.)
    if (user.deleted_at) {
      throw new ForbiddenException({
        message: 'Account scheduled for deletion.',
        code: 'ACCOUNT_DELETED',
      });
    }

    // Surface separation — the PWA never issues sessions for staff roles and
    // vice versa (hard product rule).
    assertSurfaceRole(surface, user.role);

    // D-20261206-01 (run #257): signup consent record. The PWA shows the
    // terms/privacy accept line on the login screen and passes the version it
    // displayed; first sign-in stamps it, later sign-ins refresh it (latest
    // acceptance wins). Absent/empty version = no stamp (never fabricate a
    // legal record). PDPL pair: terms_accepted_at + terms_version (0063).
    // PR-Agent r2 (PR #354) ACCEPTED residual: termsVersion is client-attested
    // (the PWA bundle carries the displayed version). A server-side allowlist
    // would drop stamps during the sequential app-deploy window on version
    // bumps — the stamp self-heals on the user's next login, and abusing the
    // field requires a valid OTP (an existing session) anyway, so the audit
    // trail records what the client claimed, by design.
    if (termsVersion && termsVersion.trim()) {
      await this.db
        .update(users)
        .set(withTimestamp({ terms_accepted_at: new Date(), terms_version: termsVersion }))
        .where(eq(users.id, user.id));
    }

    const isNewUser = !user.full_name;

    const token = this.jwt.sign(
      { sub: user.id, phone: user.phone, role: user.role },
      { expiresIn: this.config.get('JWT_EXPIRY', '7d') },
    );

    return { token, isNewUser };
  }

  async completeProfile(userId: string, dto: CompleteProfileDto) {
    // Cutover Card 2 (2026-11-16, P1): a taken auto-derived handle must never
    // block sign-up. The handle may be omitted entirely (the server derives it
    // from full_name via slugifyHandle) or derived client-side (legacy PWA);
    // either way a collision with ANOTHER user auto-picks a free suffixed
    // handle. The user can change it later in profile settings.
    const requested = dto.handle?.trim() ? dto.handle.trim() : null;
    const ownsHandle =
      requested !== null &&
      (await this.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.handle, requested))
        .limit(1)
        .then((rows) => rows.length > 0 && rows[0].id === userId));

    const finalHandle = ownsHandle
      ? requested
      : await pickFreeHandle(
          requested ?? slugifyHandle(dto.full_name ?? ''),
          false,
          (handles) =>
            this.db
              .select({ id: users.id, handle: users.handle })
              .from(users)
              .where(inArray(users.handle, handles)),
        );

    if (!finalHandle) {
      // Every candidate lost the UNIQUE-index race in one round — vanishingly
      // rare. Same stable code + shape as the conflict path below so the PWA
      // copy applies ("handle taken, another was picked" is false here; the
      // generic one-shot retry guidance is correct).
      throw new ConflictException({
        message: 'Handle already taken.',
        code: 'HANDLE_TAKEN',
      });
    }

    // P2-238 (run #153, Reviewer A): the pre-checks are check-then-act against
    // a UNIQUE column (users.handle). A concurrent claim the pre-check missed
    // makes the UPDATE lose with a raw 23505 → previously HTTP 500. Now:
    // 23505 = our candidate was taken mid-flight → retry the auto-pick (the
    // winner moved on); a changed request loses with 409 HANDLE_TAKEN.
    const MAX_HANDLE_ATTEMPTS = 3;
    let payloadHandle = finalHandle;
    for (let attempt = 1; attempt <= MAX_HANDLE_ATTEMPTS; attempt++) {
      try {
        const [updated] = await this.db
          .update(users)
          .set(
            withTimestamp({
              ...dto,
              handle: payloadHandle,
            }),
          )
          .where(eq(users.id, userId))
          .returning({
            id: users.id,
            phone: users.phone,
            full_name: users.full_name,
            handle: users.handle,
            avatar_url: users.avatar_url,
            preferred_location: users.preferred_location,
            preferred_position: users.preferred_position,
            role: users.role,
          });

        return updated;
      } catch (err) {
        if (pgUniqueViolationCode(err) !== '23505') throw err;
        if (attempt === MAX_HANDLE_ATTEMPTS) {
          throw new ConflictException({
            message: 'Handle already taken.',
            code: 'HANDLE_TAKEN',
          });
        }
        // Winner moved on — pick fresh and loop.
        const retryHandle = await pickFreeHandle(
          finalHandle,
          false,
          (handles) =>
            this.db
              .select({ id: users.id, handle: users.handle })
              .from(users)
              .where(inArray(users.handle, handles)),
        );
        if (!retryHandle) {
          throw new ConflictException({
            message: 'Handle already taken.',
            code: 'HANDLE_TAKEN',
          });
        }
        // Rebind for the next iteration (payloadHandle is `let`).
        payloadHandle = retryHandle;
      }
    }
    // Unreachable: the loop returns or throws on every path.
    throw new ConflictException({
      message: 'Handle already taken.',
      code: 'HANDLE_TAKEN',
    });
  }

  private generateOtp(): string {
   // crypto.randomInt uses the OS CSPRNG — unlike Math.random() it is
   // cryptographically secure and suitable for OTP generation.
   return randomInt(100_000, 1_000_000).toString();
 }

 /**
  * DEV ONLY — Returns a JWT for a seeded user by phone number.
  * Skips OTP entirely. Feature-gated by `DEV_LOGIN_ENABLED` in the controller
  * (P0-7, run #26: explicit opt-in replaces the old NODE_ENV string gate).
  *
  * Always signs with `expiresIn: JWT_EXPIRY || '7d'` — defense in depth so
  * the issued JWT is never non-expiring even if the controller gate is later
  * bypassed by a misconfigured deployment.
  */
 async devLogin(phone: string, surface?: 'player' | 'ops'): Promise<string> {
   const [user] = await this.db
     .select({
       id: users.id,
       phone: users.phone,
       role: users.role,
       banned_at: users.banned_at,
       suspended_until: users.suspended_until,
     })
     .from(users)
     .where(eq(users.phone, phone))
     .limit(1);

   if (!user) {
     throw new NotFoundException(
       `No user found with phone ${phone}. Seed the database first.`,
     );
   }

   if (user.banned_at) {
     throw new ForbiddenException({
       message: 'Account banned.',
       code: 'ACCOUNT_BANNED',
     });
   }
   if (user.suspended_until && user.suspended_until.getTime() > Date.now()) {
     throw new ForbiddenException({
       // End instant rides in the message — PWA blocked card shows the
       // exact date/time localized (see auth.service.ts:213 comment).
       message: `Account suspended until ${user.suspended_until.toISOString()}.`,
       code: 'ACCOUNT_SUSPENDED',
     });
   }

   // P2-423 (run #248, Strix run koralink-src_a28e): dev-login on a staging
   // deployment reachable over Tailscale previously minted a 7-DAY ADMIN JWT
   // for any seeded phone under one flag. Admin-role mints now need their own
   // explicit opt-in (default OFF), and every dev token is short-lived
   // (DEV_LOGIN_JWT_EXPIRY, default 8h) — a leaked/abused dev token expires
   // hours, not days, after it was minted.
   if (user.role === 'Admin' && this.config.get<string>('DEV_LOGIN_ADMIN_ENABLED') !== 'true') {
     throw new ForbiddenException({
       message: 'Admin dev-login requires DEV_LOGIN_ADMIN_ENABLED=true in this environment.',
       code: 'DEV_LOGIN_ADMIN_DISABLED',
     });
   }

   assertSurfaceRole(surface, user.role);

   return this.jwt.signAsync(
     {
       sub: user.id,
       phone: user.phone,
       role: user.role,
     },
     {
       // P2-423: dev tokens are SHORT-LIVED by default (8h) — deliberately
       // separate from JWT_EXPIRY so real OTP-issued sessions keep their
       // production lifetime. Set DEV_LOGIN_JWT_EXPIRY to override in dev.
       expiresIn: this.config.get<string>('DEV_LOGIN_JWT_EXPIRY', '8h'),
     },
   );
}
}
