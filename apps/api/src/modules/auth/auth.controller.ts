import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  UseGuards,
  Patch,
  ForbiddenException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBadRequestResponse,
  ApiCookieAuth,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';

import { isCookieSecure } from '../../common/utils/env-flags';
import { TurnstileService } from '../../common/captcha/turnstile.service';
import { verifyCaptchaOrThrow } from '../../common/captcha/verify-captcha';
import {
  AUTH_COOKIE_NAME,
  authCookieOptions,
  clearSessionCookie,
} from './cookie-options';
import { AuthService } from './auth.service';
import { SendOtpDto } from './dto/send-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { CompleteProfileDto } from './dto/complete-profile.dto';
import { DevLoginDto } from './dto/dev-login.dto';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly turnstile: TurnstileService,
  ) {}

  // ── POST /auth/send-otp ──────────────────────────────────────────────────
  // P2-19 (run #22): route-level cap — 3 sends/min/IP on top of the global
  // 60/min and the per-phone caps in otp-store (60s cooldown, 10 SMS/day,
  // 5-fail lockout). Bounds SMS pumping from distributed loops.
  // P2-19 (run #27): per-IP DAILY cap (50/day) layered on top — the
  // route-level @Throttle is per-minute and a script can pump 3/min forever.
  // The daily cap reuses OtpStoreService's per-IP counter (cache-backed,
  // same sliding-TTL semantics as the per-phone counter).
  @Post('send-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({ summary: 'Send a one-time password via Unifonic SMS' })
  @ApiOkResponse({ description: 'OTP sent successfully.' })
  @ApiBadRequestResponse({ description: 'Invalid Saudi phone number.' })
  async sendOtp(@Body() dto: SendOtpDto, @Req() req: Request) {
    // Express + trust proxy puts the originating IP in req.ip when configured;
    // falls back to req.socket.remoteAddress when proxies are not set. The IP
    // is optional — when null (e.g. a unit-test caller) the per-IP cap is
    // simply skipped, leaving the per-phone + per-minute caps in force.
    const ip = req.ip ?? req.socket?.remoteAddress ?? undefined;
    // ── F1 (launch lane, run #212): human-proof gate BEFORE any counter or
    // OTP write. Fail-closed 400 CAPTCHA_REQUIRED when armed without a valid
    // token; zero behavior change while TURNSTILE_ENABLED is unset.
    // P2-382 (run #219): shared helper — parity with the email send route is
    // pinned by turnstile-parity.spec.ts. SMS surfaces rejections via the
    // shared coded-exception path (no surfaceCaptchaAs400 flag).
    await verifyCaptchaOrThrow(this.turnstile, dto.turnstileToken, ip);
    await this.authService.sendOtp(dto.phone, ip);
    return { message: 'OTP sent.' };
  }

  // ── POST /auth/verify-otp ────────────────────────────────────────────────
  // P2-241 (Reviewer A run #153): route-level cap mirroring send-otp. The
  // global 60/min alone lets a distributed loop guess 60 codes/min per IP
  // against a 6-digit space — the same 3/min/IP bound the send path has.
  // Per-phone lockout (5 fails → 15 min) stays the primary defense; this
  // bounds the noise per source.
  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({
    summary: 'Verify OTP and receive an HttpOnly session cookie',
  })
  @ApiOkResponse({
    description:
      'OTP verified. Sets an `access_token` HttpOnly cookie. ' +
      'The JWT is returned in the body ONLY when the request opts in with responseToken:true ' +
      '(cross-origin clients — same contract as the email channel).',
  })
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { token, isNewUser } = await this.authService.verifyOtp(
      dto.phone,
      dto.code,
      dto.surface,
    );

    // P1-72 (run #188) + sameSite independence (PR #216 r2): the `secure`
    // (COOKIE_SECURE flag) and `sameSite` (NODE_ENV-derived) axes now live in
    // ONE place — authCookieOptions() in cookie-options.ts — so the logout
    // route can clear the cookie with EXACTLY the attributes it was set with.
    // Unset COOKIE_SECURE = legacy NODE_ENV derivation, prod unchanged.

    // Issue the JWT exclusively as an HttpOnly cookie — never in the body.
    // (Exception, documented: the email+OTP flow's opt-in `responseToken`,
    // email-auth.controller.ts — required by prod's cross-origin topology.)
    res.cookie(AUTH_COOKIE_NAME, token, {
      ...authCookieOptions(this.configService),
      maxAge: SEVEN_DAYS_MS,
    });

    // P2-11 exception, now on BOTH channels (email: email-auth.controller.ts,
    // phone: here): when the request opts in with `responseToken:true`, the
    // JWT also rides the body. Prod's cross-origin topology (vercel.app PWA
    // ↔ onrender API) cannot store the cross-site cookie, so an opt-in body
    // token is the only way a phone-OTP signup keeps a session past its
    // first authenticated call. Legacy callers see { isNewUser } unchanged.
    return dto.responseToken === true ? { isNewUser, token } : { isNewUser };
  }

  // ── POST /auth/complete-profile ──────────────────────────────────────────
  @Patch('complete-profile')
  @UseGuards(JwtCookieAuthGuard)
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Complete player profile after first login' })
  async completeProfile(
    @CurrentUser() user: { sub: string },
    @Body() dto: CompleteProfileDto,
  ) {
    return this.authService.completeProfile(user.sub, dto);
  }

  // ── POST /auth/logout ────────────────────────────────────────────────────
  // t_fab64da1 (owner, 2026-12-02): "Log out" never ended the session — the
  // PWA only wiped localStorage while the HttpOnly `access_token` cookie
  // stayed valid for its full 7-day life (cookie-only GET /users/me → 200
  // after sign-out). This route DELETES that cookie with the SAME attributes
  // the cookie was set with (Express requires the name + path + sameSite +
  // secure + httpOnly pair to match, or the browser keeps the old cookie) —
  // both sides derive from authCookieOptions() so they cannot drift.
  //
  // Scope note: this kills the browser's SESSION (the cookie). It is NOT
  // token revocation — a copied bearer token still lives until exp. The
  // owner-approved design for real revocation (token version / short-life +
  // refresh) is a separate post-launch card.
  //
  // No guard: logout must never fail — an expired/garbage token is still a
  // logout. 204 always. Throttled like every other auth route (an anonymous
  // endpoint should still bound request pumping; 10/min/IP is generous for
  // a human and useless for a flood).
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({
    summary: 'Log out — clears the HttpOnly `access_token` session cookie',
  })
  @ApiOkResponse({ description: 'Session cookie cleared (204, no body).' })
  async logout(
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    return clearSessionCookie(this.configService, res);
  }

  // ── POST /auth/dev-login — DEV ONLY — bypass SMS OTP ─────────────────────
  // P0-7 (run #26): gated by an explicit `DEV_LOGIN_ENABLED` env flag (default
  // DISABLED). The previous `NODE_ENV === 'production'` string compare was the
  // run-#25 Strix finding (CVSS 9.1) — any Tailscale-reachable deployment
  // running NODE_ENV=development had admin-token minting open. The token itself
  // is now always signed with `expiresIn: JWT_EXPIRY` (defense in depth).
  @Post('dev-login')
  @HttpCode(HttpStatus.OK)
  // run-3 audit (api-auth:dev-login-throttle, fixed run #129): route-level cap
  // mirroring send-otp — the global 60/min throttle alone lets a script pump
  // 3 token-mints/minute forever against a route that bypasses OTP entirely.
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({
    summary:
      '[DEV ONLY] Login as a seeded user by phone. Sets auth cookie directly.',
  })
  async devLogin(
    @Body() dto: DevLoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const isEnabled =
      this.configService.get<string>('DEV_LOGIN_ENABLED') === 'true';
    if (!isEnabled) {
      throw new ForbiddenException(
        'dev-login is disabled in this environment',
      );
    }

    const token = await this.authService.devLogin(dto.phone, dto.surface);

    // P1-72 (run #188) + P2-241 (run #153): same shared derivation as
    // verify-otp — the only DELIBERATE asymmetry left is sameSite: dev-login
    // answers only when DEV_LOGIN_ENABLED=true (staging/local — production
    // throws at boot, D-20261121-01), where lax matches the interactive
    // login flows. authCookieOptions() covers this combination exactly.
    const secureCookie = isCookieSecure(this.configService);

    res.cookie(AUTH_COOKIE_NAME, token, {
      ...authCookieOptions(this.configService),
      sameSite: 'lax',
      maxAge: SEVEN_DAYS_MS,
    });

    return { message: 'Dev login successful.', token };
  }
}
