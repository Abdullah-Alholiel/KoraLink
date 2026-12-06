import { IsEmail, IsString, Length, IsIn, IsOptional, IsBoolean, MaxLength, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class EmailSendOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  // F1 (run #212): Turnstile token — armed-optional like the phone flow
  // (controller fails closed 400 CAPTCHA_REQUIRED when TURNSTILE_ENABLED).
  @ApiPropertyOptional({
    description: 'Cloudflare Turnstile widget token (required when TURNSTILE_ENABLED)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  turnstileToken?: string;
}

export class EmailVerifyOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  @ApiProperty({ example: '123456', description: '6-digit OTP code' })
  @IsString()
  @Length(6, 6)
  code: string;

  /** Which app is logging in — same surface separation as the phone flow. */
  @ApiPropertyOptional({ enum: ['player', 'ops'], description: 'Calling surface' })
  @IsOptional()
  @IsIn(['player', 'ops'])
  surface?: 'player' | 'ops';

  /**
   * P2-11 documented exception (email-otp-login Gate 2): when true, the JWT
   * is ALSO returned in the body. Exists solely because prod runs the API on
   * render.com while the PWA lives on vercel.app — SameSite=strict cookies
   * cannot cross that origin boundary. Explicit opt-in only.
   */
  @ApiPropertyOptional({ default: false, description: 'Return the JWT in the body (cross-origin deploys)' })
  @IsOptional()
  @IsBoolean()
  responseToken?: boolean;

  /** D-20261206-01 (run #257): terms version shown on the login accept line
   *  — stamps terms_accepted_at + terms_version on success (same contract
   *  as the phone flow). Omitted = no stamp. */
  @ApiPropertyOptional({ description: 'Terms version shown on the login accept line' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  // PR-Agent r1 (PR #354): reject whitespace-only versions at the door.
  @Matches(/^\S+$/, { message: 'termsVersion must be visible characters (e.g. 2026-12).' })
  termsVersion?: string;
}
