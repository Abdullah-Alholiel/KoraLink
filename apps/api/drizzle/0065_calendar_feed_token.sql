-- 0065: calendar subscribe feed capability token (P2-446 — Reviewer B #255 gap-2).
-- One opt-in token per user; the bearer of the URL can read the user's UPCOMING
-- MATCH ROSTER as an ICS feed (phone-calendar subscribe). Opt-in: NULL until the
-- user explicitly enables the feed from My Games. Revocable: DELETE nulls the
-- column, instantly invalidating every copy of the URL.
-- 43 chars = 32 random bytes base64url unpadded (256-bit capability).
ALTER TABLE "public"."users" ADD COLUMN "calendar_token" varchar(43);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_calendar_token_uidx" ON "users" ("calendar_token") WHERE "calendar_token" IS NOT NULL;
