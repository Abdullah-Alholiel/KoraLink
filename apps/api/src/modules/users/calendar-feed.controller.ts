import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { UsersService } from './users.service';
import { escapeIcsText } from '../../common/security/ics-text';

/**
 * P2-446 (run #260): the subscribe-able ICS calendar feed.
 *
 * DELIBERATELY outside the class-level JwtCookieAuthGuard of UsersController:
 * phone calendar apps subscribe with a bare URL and cannot present the app's
 * JWT cookie. AuthN is the CAPABILITY TOKEN in the path (32 random bytes —
 * unguessable, opt-in, revocable by DELETE /users/me/calendar-token). Scope
 * is the owner's own upcoming roster (member-scoped, P2-22-equivalent: the
 * feed exposes nothing the owner cannot already see, and never another
 * user's data).
 *
 * Deliberately a DISTINCT controller file (run-#186 lesson: never assume a
 * free filename in a crowded module dir — `users.controller.ts` carries the
 * class-level guard this file must NOT inherit).
 */
@ApiTags('users')
@Controller('users')
export class CalendarFeedController {
  constructor(
    private readonly usersService: UsersService,
    private readonly config: ConfigService,
  ) {}

  /** RFC 5545 UTC timestamp: 20261208T011234Z */
  private toIcsDate(d: Date): string {
    return d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  }

  @Get('calendar/:token')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @ApiOperation({ summary: 'Subscribe-able ICS feed of the token owner’s upcoming matches' })
  async getCalendarFeed(@Param('token') token: string, @Res() res: Response) {
    // Shape guard: our tokens are 43 base64url chars — anything else (path
    // probing, another capability scheme, `..`) is 404 without a DB hit.
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new NotFoundException('Calendar feed not found.');
    }
    // PR-Agent #360 r1 (REAL, fixed pre-merge): a valid token with zero
    // upcoming matches must still render a valid (empty) VCALENDAR — the
    // calendar app's FIRST fetch happens right after subscribe, and a 404
    // there makes some clients surface "subscription failed" or drop it.
    // Uniform 404 semantics are UNCHANGED for invalid tokens: unknown AND
    // revoked both fail the owner lookup below (getCalendarFeed returns []),
    // so third parties probing random tokens still get 404 — no enumeration.
    const owner = await this.usersService.getCalendarFeedOwner(token);
    if (!owner) {
      throw new NotFoundException('Calendar feed not found.');
    }
    const events = await this.usersService.getCalendarFeedRows(owner.id);

    // Player URL for the event page link (P1-17d: strip CR/LF from env — a
    // misconfigured value must not inject ICS content lines).
    const playerUrl = (
      this.config.get<string>('PLAYER_URL', 'https://koralink.app') ?? 'https://koralink.app'
    )
      .replace(/[\r\n]+/g, '')
      .replace(/\/+$/, '')
      .split(',')[0]; // PLAYER_URL may be a comma list (CORS allowlist) — first entry is canonical

    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//KoraLink//Match Calendar Feed//EN',
      'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:KoraLink Matches',
      'REFRESH-INTERVAL;VALUE=DURATION:PT12H',
    ];
    for (const m of events) {
      const start = new Date(m.scheduled_at);
      const end = new Date(start.getTime() + (m.duration_mins ?? 60) * 60 * 1000);
      const location = [m.venue_name, m.venue_address].filter(Boolean).join(', ');
      lines.push(
        'BEGIN:VEVENT',
        // Stable UID: calendar apps UPDATE the event on re-sync instead of
        // duplicating it every refresh.
        `UID:${m.id}@koralink`,
        'DTSTAMP:' + this.toIcsDate(new Date()),
        `SUMMARY:${escapeIcsText(m.title)}`,
        `DTSTART:${this.toIcsDate(start)}`,
        `DTEND:${this.toIcsDate(end)}`,
        ...(location ? [`LOCATION:${escapeIcsText(location)}`] : []),
        `DESCRIPTION:${escapeIcsText(`${m.match_type} • ${m.gender_rule} • via KoraLink`)}`,
        `URL:${playerUrl}/match/${m.id}`,
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="koralink-matches.ics"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(lines.join('\r\n'));
  }
}
