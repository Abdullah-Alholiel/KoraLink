import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';

import { TurnstileService } from '../../common/captcha/turnstile.service';
import { verifyCaptchaOrThrow } from '../../common/captcha/verify-captcha';
import {
  AUTH_COOKIE_NAME,
  authCookieOptions,
  clearSessionCookie,
} from './cookie-options';
import { EmailOtpService } from './email-otp.service';
import { EmailSendOtpDto, EmailVerifyOtpDto } from './dto/email-otp.dto';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Email + OTP login (P0-9 / email-otp-login cycle).
 *
 * Contracts: docs/plans/email-otp-login/03-program-design.md.
 * Mirrors the phone flow's cookie semantics EXACTLY, with one documented
 * exception (P2-11): `responseToken: true` returns the JWT in the body,
 * because prod's cross-origin topology (render API ↔ vercel PWA) cannot
 * deliver a SameSite=strict cookie. Opt-in per request, off by default.
 */
@ApiTags('auth')
@Controller('auth/email')
export class EmailAuthController {
  constructor(
    private readonly emailOtpService: EmailOtpService,
    private readonly configService: ConfigService,
    private readonly turnstile: TurnstileService,
  ) {}

  // ── POST /auth/email/send-otp ────────────────────────────────────────
  // Same layered caps as the phone flow: 3/min/IP here + Redis-side
  // cooldown (60s), per-address daily (10) and per-IP daily (50) — keyed
  // `email:<addr>` in disjoint namespaces from the phone counters.
  // ALWAYS 202 with a non-committal body (anti-enumeration: the response
  // never reveals whether the address has an account).
  @Post('send-otp')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({ summary: 'Send a one-time password via email (Resend)' })
  @ApiOkResponse({ description: 'Accepted — email dispatched if the address can receive login codes.' })
  @ApiBadRequestResponse({ description: 'Invalid email address.' })
  async sendEmailOtp(@Body() dto: EmailSendOtpDto, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? undefined;
    // ── F1 (launch lane, run #212): same fail-closed gate as the phone flow.
    // NOTE the documented asymmetry: unlike the phone flow, this route's
    // 202 anti-enumeration contract means the captcha rejection surfaces as a
    // 400 CAPTCHA_REQUIRED (it cannot leak send status). P2-382 (run #219):
    // the shared helper's surfaceCaptchaAs400 flag pins that 400 surface;
    // parity with the phone route is pinned by turnstile-parity.spec.ts.
    await verifyCaptchaOrThrow(this.turnstile, dto.turnstileToken, ip, {
      surfaceCaptchaAs400: true,
    });
    await this.emailOtpService.requestEmailOtp(dto.email.toLowerCase(), ip);
    return {
      message:
        'If that address can receive login codes, an email is on its way.',
    };
  }

  // ── POST /auth/email/verify-otp ──────────────────────────────────────
  // P2-241 (Reviewer A run #153): route-level cap — same 3/min/IP as the
  // phone verify-otp and both send-otp routes (per-key fail lockout in
  // OtpStoreService remains the primary defense).
  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({
    summary: 'Verify email OTP and receive an HttpOnly session cookie',
  })
  @ApiOkResponse({
    description:
      'OTP verified. Sets the `access_token` HttpOnly cookie. The JWT is ' +
      'returned in the body ONLY when the request opted in with responseToken:true.',
  })
  async verifyEmailOtp(
    @Body() dto: EmailVerifyOtpDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const email = dto.email.toLowerCase();
    const { token, isNewUser } = await this.emailOtpService.verifyEmailOtp(
      email,
      dto.code,
      dto.surface,
      dto.termsVersion,
    );

    // P1-72 (run #188) + PR #216 r2 — shared derivation (cookie-options.ts):
    // COOKIE_SECURE drives `secure`, NODE_ENV drives sameSite, the two axes
    // independent, identical to the phone flow's cookie byte-for-byte.
    res.cookie(AUTH_COOKIE_NAME, token, {
      ...authCookieOptions(this.configService),
      maxAge: SEVEN_DAYS_MS,
    });

    // P2-11 exception — explicit opt-in only. Default payload matches the
    // phone flow byte-for-byte: { isNewUser } and no token.
    return dto.responseToken === true ? { isNewUser, token } : { isNewUser };
  }

  // ── POST /auth/email/logout ──────────────────────────────────────────
  // t_fab64da1 (owner, 2026-12-02): the email flow sets the SAME
  // `access_token` cookie, so it gets the same logout surface (aliases the
  // phone route's handler — one shared implementation, no drift). Same
  // contract: no guard, 204 always, best-effort for any client state.
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({
    summary: 'Log out (email surface) — clears the session cookie',
  })
  @ApiNoContentResponse({
    description: 'Session cookie cleared (204, no body) — answers 204 with or without a valid session.',
  })
  async logoutEmail(
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    return clearSessionCookie(this.configService, res);
  }
}
