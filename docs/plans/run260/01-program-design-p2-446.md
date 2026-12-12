# Run #260 — P2-446 ICS Subscribe Feed (cycle docs)

## Gate 0 — Retro (area audit)

- Existing surface: `GET /matches/:id/calendar` (matches.controller.ts:78-139) — one-shot ICS,
  JWT-cookie guarded, viewer-scoped via `getCalendarMatch(matchId, viewerId)` (P2-22: private
  matches members-only; the file carries venue address = an export). RFC 5545 escaping via
  `escapeIcsText` (common/security/ics-text.ts). `PLAYER_URL` env with CRLF strip (P1-17d).
- Gap (Reviewer B #255 gap-2): recurring-series players (8-week leagues, PR #348) must re-export
  per match. No subscribe-able feed exists.
- Tech debt check: no `::uuid` casts on the surface, no `eq(col,null)`; users module carries
  throttled me-routes precedent (3-10/min).

## Gates 1-3 — Program design (single compact doc)

**User story:** As a player in a weekly series, I subscribe ONCE from My Games; my phone calendar
shows every upcoming match I'm rostered on, refreshed automatically.

**Contract (exact shapes):**
1. `POST /users/me/calendar-token` (JWT guard, @Throttle 3/min) → `201 { feedUrl: string,
   webcalUrl: string }` — creates the token if absent, returns the existing one otherwise
   (idempotent). feedUrl = `${PLAYER_URL}/api/v1/users/calendar/<token>`.
2. `DELETE /users/me/calendar-token` (JWT guard) → `200 { revoked: true }`; 404 if none exists.
3. `GET /users/calendar/:token` (NO auth — capability token) → `200 text/calendar` VCALENDAR of
   upcoming roster matches; 404 on unknown token (uniform, no enumeration).
4. DB: migration **0065** `ALTER TABLE users ADD COLUMN calendar_token varchar(43)` + partial
   unique index (`WHERE calendar_token IS NOT NULL`). Additive. Token = 32 random bytes
   base64url = 43 chars, url-safe, no padding (crypto.randomBytes).
5. Feed events: matches where user is on the roster (match_players join) AND
   `scheduled_at >= now() - 24h` (recently-finished stay visible briefly) AND status !=
   Cancelled, ORDER BY scheduled_at, LIMIT 200. UID = `<matchId>@koralink` (stable → calendar
   apps dedupe on re-sync). Private matches: roster scoping IS the access control (P2-22
   equivalent — a subscriber can only ever see their own roster).
6. TS signatures:
   - `UsersService.ensureCalendarToken(userId): Promise<{ token: string }>`
   - `UsersService.revokeCalendarToken(userId): Promise<void>` (throws NotFoundException when none)
   - `UsersService.getCalendarFeed(token): Promise<Array<{id,title,match_type,gender_rule,scheduled_at,duration_mins,venueName}>>`
7. i18n (EN+AR parity): `myGames.calendarFeed`, `myGames.calendarFeedHint`, `myGames.calendarSubscribe`,
   `myGames.calendarCopied`, `myGames.calendarRevoke`, `myGames.calendarRevoked`, `myGames.calendarRevokeFail`.

**Scope IN:** token routes + feed endpoint + migration + PWA subscribe affordance on My Games.
**Scope OUT:** per-match ICS route changes (stays), per-series grouping, calendar-reminders tuning.

**Gate 3 checklist:** mutations return explicit typed shapes (no bare rows) ✓ · every
user-facing string has EN+AR keys ✓ · token never logged, never returned except to its owner ✓ ·
uniform 404 on bad token ✓ · LIKE-escape N/A (no search) ✓ · raw SQL uses ::text (varchar ids) ✓

## Gate 4 — Slices

1. Migration 0065 + schema column + journal/snapshot triplet → journal tripwire 8/8.
2. Service methods + unit spec (ensure/revoke/getCalendarFeed) → jest green.
3. Controller routes (auth pair in UsersController + feed controller) → tsc + turbo.
4. PWA Subscribe row on My Games + i18n → vitest green.
5. Live E2E: ensure → feed 200 with real events → revoke → feed 404.
