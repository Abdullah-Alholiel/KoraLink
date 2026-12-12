import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Patch,
  Body,
  Query,
  Res,
  Req,
  UseGuards,
  UseInterceptors,
  HttpCode,
  HttpStatus,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiCookieAuth,
} from '@nestjs/swagger';

import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePushPreferencesDto } from './dto/update-push-preferences.dto';
import { RequestPhoneChangeDto } from './dto/request-phone-change.dto';
import { VerifyPhoneChangeDto } from './dto/verify-phone-change.dto';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { MAX_AVATAR_BYTES } from '../../common/storage/storage.service';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';

@ApiTags('users')
@ApiCookieAuth('access_token')
@UseGuards(JwtCookieAuthGuard)
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
  ) {}

  // ── GET /users/search?q= — Search users ──────────────────
  // Must be defined BEFORE `:id` routes to avoid collision
  @Get('search')
  @ApiOperation({ summary: 'Search users by name or handle' })
  @ApiOkResponse({ description: 'Matching users.' })
  searchUsers(@Query('q') q: string) {
    return this.usersService.searchUsers(q);
  }

  // ── GET /users/me ──────────────────────────────────────
  @Get('me')
  @ApiOperation({ summary: 'Get authenticated user profile with stats' })
  @ApiOkResponse({ description: 'User profile data.' })
  getProfile(@CurrentUser() user: { sub: string }) {
    return this.usersService.getProfile(user.sub);
  }

  // ── GET /users/me/stats ─────────────────────────────────
  @Get('me/stats')
  @ApiOperation({ summary: 'Get authenticated user game stats' })
  @ApiOkResponse({ description: 'User stats summary.' })
  getStats(@CurrentUser() user: { sub: string }) {
    return this.usersService.getStats(user.sub);
  }

  // ── GET /users/me/matches ───────────────────────────────
  @Get('me/matches')
  @ApiOperation({ summary: 'Get matches the user has joined' })
  @ApiOkResponse({ description: 'List of joined matches.' })
  getMyMatches(@CurrentUser() user: { sub: string }) {
    return this.usersService.getMyMatches(user.sub);
  }

  // ── GET /users/me/discussions ────────────────────────────
  @Get('me/discussions')
  @ApiOperation({ summary: 'Get unified discussion list for Messages screen' })
  @ApiOkResponse({ description: 'Discussions with last message preview.' })
  getMyDiscussions(
    @CurrentUser() user: { sub: string },
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    return this.usersService.getMyDiscussions(
      user.sub,
      page ? parseInt(page, 10) || 1 : 1,
      perPage ? parseInt(perPage, 10) || 30 : 30,
    );
  }

  // ── PATCH /users/me ────────────────────────────────────
  @Patch('me')
  @ApiOperation({ summary: 'Update authenticated user profile' })
  @ApiOkResponse({ description: 'Updated user profile.' })
  updateProfile(
    @CurrentUser() user: { sub: string },
    @Body() dto: UpdateProfileDto,
  ) {
    return this.usersService.updateProfile(user.sub, dto);
  }

  // ── POST /users/me/avatar — P2-50 (run #181) ─────────────────────────────
  // Multipart avatar upload. The STORAGE piece lives in MediaService (same
  // module that owns venue images); the flag gate rides the controller so an
  // unconfigured deployment rejects before any multipart parsing cost.
  // Explicit env flag (AVATAR_UPLOAD_ENABLED) — never a NODE_ENV string gate
  // (P0-7 class). 5/min/IP on top of the global cap.
  @Post('me/avatar')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  // Same multer posture as the venue route (PR-Agent r1, run #170): fileSize
  // aborts the stream at 2 MB pre-buffer; files=1 pins the single-file shape.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_AVATAR_BYTES, files: 1 } }))
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Upload my avatar (2 MB max; JPEG/PNG/WebP; feature-flagged)' })
  @ApiCreatedResponse({
    description: '{ avatarUrl } — the canonical /media/avatars/... path.',
    schema: {
      type: 'object',
      properties: { avatarUrl: { type: 'string', example: '/media/avatars/<uid>/<sha256>.jpg' } },
    },
  })
  uploadAvatar(
    @CurrentUser() user: { sub: string },
    @UploadedFile() file: Express.Multer['File'] | undefined,
  ) {
    // P0-7 posture: explicit opt-in flag, default OFF — never a NODE_ENV gate.
    const isEnabled =
      this.configService.get<string>('AVATAR_UPLOAD_ENABLED') === 'true';
    if (!isEnabled) {
      throw new ForbiddenException('Avatar upload is not enabled.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    return this.usersService.uploadAvatar(user.sub, {
      buffer: file.buffer,
      size: file.size,
      mimetype: file.mimetype,
    });
  }

  // ── PATCH /users/me/push-preferences — P1-20 (run #13) + P0-5 (run #28) ──
  @Patch('me/push-preferences')
  @ApiOperation({ summary: 'Update push delivery preferences (mute, quiet hours, per-category)' })
  @ApiOkResponse({ description: 'Full push preference set after the update.' })
  updatePushPreferences(
    @CurrentUser() user: { sub: string },
    @Body() dto: UpdatePushPreferencesDto,
  ) {
    return this.usersService.updatePushPreferences(user.sub, dto);
  }

  // ── GET /users/me/push-preferences — P0-5 (run #28) ─────────────────
  // Companion read so the PWA can rehydrate prefs on cold load (the Zustand
  // store doesn't carry the field; the profile page already fetches
  // /users/me so adding a parallel call would be wasteful — this lives on
  // the same handler for free).
  @Get('me/push-preferences')
  @ApiOperation({ summary: 'Read the authenticated user\'s push preferences' })
  @ApiOkResponse({ description: 'Full push preference set.' })
  getPushPreferences(@CurrentUser() user: { sub: string }) {
    return this.usersService.getPushPreferences(user.sub);
  }

  // ── POST /users/me/change-phone/request — P1-19 (run #44) ───────────
  // Step 1 of the lost-SIM recovery flow: dispatch a fresh OTP to the NEW
  // number under the scoped otp:change:* key. Auth-guarded (the caller still
  // has their OLD session); abuse caps (60s cooldown, 10/day/phone,
  // 50/day/IP) are the SAME counters the login flow uses — one SMS budget.
  // 409 when the new number is already registered (localized client-side
  // via errors.conflict + profile.changePhoneNumberTaken).
  @Post('me/change-phone/request')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @ApiOperation({
    summary: 'Request an OTP for changing the account phone number',
  })
  @ApiOkResponse({ description: 'OTP dispatched to the new number.' })
  @ApiBadRequestResponse({ description: 'Invalid Saudi phone number, or number already in use.' })
  requestPhoneChange(
    @CurrentUser() user: { sub: string },
    @Body() dto: RequestPhoneChangeDto,
    @Req() req: Request,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? undefined;
    return this.usersService.requestPhoneChange(user.sub, dto.phone, ip);
  }

  // ── POST /users/me/change-phone/verify — P1-19 (run #44) ────────────
  // Step 2: consume the OTP, flip users.phone, write the audit activity
  // (verb phone_changed, migration 0037). Returns the same populated
  // profile shape as PATCH /users/me so the client reconciles in one
  // round-trip. Live JWTs stay valid (session resolves by `sub`).
  @Post('me/change-phone/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({ summary: 'Verify the OTP and move the account to the new number' })
  @ApiOkResponse({ description: 'Updated profile (same shape as PATCH /users/me).' })
  @ApiBadRequestResponse({ description: 'Invalid or expired OTP.' })
  verifyPhoneChange(
    @CurrentUser() user: { sub: string },
    @Body() dto: VerifyPhoneChangeDto,
  ) {
    return this.usersService.verifyPhoneChange(user.sub, dto.phone, dto.code);
  }

  // ── P2-446 (run #260): ICS subscribe-feed token management ─────────────

  /**
   * Enable (idempotent) the user's calendar subscribe feed and return the
   * URLs to hand to a phone calendar app. The feed URL carries a capability
   * token — it grants READ of the user's upcoming roster to whoever holds
   * it, so it is returned ONLY here (auth-gated, throttled) and never
   * logged.
   */
  @Post('me/calendar-token')
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Enable (idempotent) the calendar subscribe feed' })
  @ApiCreatedResponse({
    schema: {
      type: 'object',
      properties: {
        feedUrl: { type: 'string' },
        webcalUrl: { type: 'string' },
      },
      required: ['feedUrl', 'webcalUrl'],
    },
  })
  async ensureCalendarToken(@CurrentUser() user: { sub: string }) {
    const { token } = await this.usersService.ensureCalendarToken(user.sub);
    // House pattern (mailer-users.service.ts:46): API_PUBLIC_URL first — it
    // is the single externally-reachable origin — falling back to PLAYER_URL
    // (dev). CR/LF stripped (P1-17d discipline), trailing slash stripped.
    // PLAYER_URL may be a COMMA LIST (CORS allowlist) — like the feed
    // controller, only the first entry is the canonical public origin; the
    // raw comma list would corrupt the URL (caught live, run #260 E2E).
    const base = (
      this.configService.get<string>('API_PUBLIC_URL', '') ||
      this.configService.get<string>('PLAYER_URL', 'http://localhost:3000') ||
      'http://localhost:3000'
    )
      .split(',')[0]
      .replace(/[\r\n]+/g, '')
      .replace(/\/+$/, '');
    const feedUrl = `${base}/api/v1/users/calendar/${token}`;
    return { feedUrl, webcalUrl: feedUrl.replace(/^https?:\/\//, 'webcal://') };
  }

  /**
   * Revoke the calendar feed — every copy of the subscribed URL starts 404ing
   * on the calendar app's next refresh. 404 when no feed is active (idempotent
   * delete semantics are deliberately NOT offered: revoking something that
   * does not exist is a client bug worth surfacing).
   */
  @Delete('me/calendar-token')
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke the calendar subscribe feed' })
  async revokeCalendarToken(@CurrentUser() user: { sub: string }) {
    await this.usersService.revokeCalendarToken(user.sub);
    return { revoked: true };
  }

  /**
   * P2-457 (run #264): mount-time status for the My Games subscribe row.
   * Deliberately returns ONLY `{ enabled }` — the capability token is
   * copy-only by design (see the POST handler above); a status read must
   * never re-serve it.
   */
  @Get('me/calendar-token')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @ApiOperation({ summary: 'Calendar feed status (enabled flag only)' })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
    },
  })
  async getCalendarTokenStatus(@CurrentUser() user: { sub: string }) {
    return this.usersService.getCalendarTokenStatus(user.sub);
  }

  // ── GET /users/:id — Public profile ──────────────────────
  @Get(':id')
  @ApiOperation({ summary: 'Get public user profile by ID' })
  @ApiOkResponse({ description: 'Public user profile.' })
  getPublicProfile(@Param('id') id: string, @CurrentUser() user: { sub: string }) {
    return this.usersService.getPublicProfile(id, user.sub);
  }

  // ── DELETE /users/me — P0-6 PDPL soft-delete (run #29) ────
  // Idempotent: a second call returns the existing deleted_at. The
  // response includes a `restore_token` (purpose: 'restore' JWT) the
  // PWA persists and uses to call POST /users/me/restore within the
  // 30-day grace window.
  @Delete('me')
  @ApiOperation({
    summary: 'PDPL soft-delete account (30-day grace before hard purge)',
  })
  @ApiOkResponse({
    description: 'Deletion scheduled; restore_token is a one-time JWT for restore.',
  })
  deleteMyAccount(@CurrentUser() user: { sub: string }) {
    return this.usersService.softDelete(user.sub);
  }

  // ── POST /users/me/restore — P0-6 PDPL restore (run #29) ──
  // Idempotent on an active user (returns populated profile). On a
  // deleted user, sets deleted_at = NULL and returns the populated
  // profile. Requires a JWT with purpose: 'restore' (or an active
  // session — idempotent no-op path).
  @Post('me/restore')
  @ApiOperation({ summary: 'PDPL restore (only valid within 30-day grace window)' })
  @ApiOkResponse({ description: 'Restored profile (or current profile if not deleted).' })
  restoreMyAccount(@CurrentUser() user: { sub: string }) {
    return this.usersService.restoreUser(user.sub);
  }

  // ── GET /users/me/export — P0-6 PDPL data export (run #29) ──
  // Returns a JSON envelope of 8 data groups (profile, matches, wallet,
  // transactions, disputes, reports, activities, push_subscriptions).
  // Profile + push_subscriptions are redacted (no internal columns,
  // no device crypto). The PWA downloads as a file.
  @Get('me/export')
  @ApiOperation({ summary: 'PDPL data export (downloadable JSON of all user data)' })
  @ApiOkResponse({ description: 'A JSON envelope of the user\'s data groups.' })
  async exportMyData(
    @CurrentUser() user: { sub: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.usersService.exportUserData(user.sub);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="koralink-export-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    return data;
  }
}
