# Run #262 — Cycle: P2-455 broadcast history (player announcements) + broadcasts offline guard

## Gate 0 — Retrospective (compact)

Baseline: run #261 closeout `0f8bd950` (3 PRs: #361 cal-privacy, #362 lawyer-docs, #363 mailer-urls).
fix:feat ratio healthy (fixes were PR-Agent round-trips, not regressions).

**ADMIN STATE CHECK (Phase 3.5 step-0, MANDATORY):** `git status --short apps/admin apps/api/src/modules/partner apps/api/src/modules/admin` → CLEAN. No in-flight Abdullah work. `koralink-admin.service` active. Admin-lane rotation honored (262%4=2).

**Reviewer A (#262, glm-5.3-flash, 31 calls):** 0 CRITICAL / 0 IMPORTANT / 3 MINOR.
Claims≠facts: 2 of 3 REFUTED (INNER-JOIN "purged rows vanish" — purge ANONYMIZES users rows
in place, `full_name='Deleted User'`, never hard-deletes; INNER JOINs keep matching; only
push_subscriptions is hard-deleted). 1 REAL: stale comment `partner.controller.ts:63`
("Admin bypasses" under class-level `@Roles('VenueOwner')` that 403s admins) — doc drift,
folds into the next partner touch, no code this run.

**Reviewer B (#262):** 0 P0/P1. 3 P2 polish. REAL find adopted this run: broadcasts page
(`apps/admin/src/app/(dashboard)/broadcasts/page.tsx`) has NO `useOnline` offline guard
(0 occurrences vs venues' 2) — compose/drill-down while offline surfaces as a generic
classified error instead of the proactive offline state. Small admin-lane hardening item.

**Run-#261 claims verified:** P2-456 mailer guards VERIFIED (both builders first-origin +
CR/LF strip, 7 spec pins) · D-20261208-03 lawyer package VERIFIED (README, UNVERIFIED flag,
appendix rows, tripwire pins). in_review → cleared.

**Hex lane:** clean (all 10 metrics at baseline).

**Sentry triage (24h):** KORALINK-API-1C (Neon quota ×120) + KORALINK-API-1F (push sweep ×23)
= legacy Render/Neon stack noise (server_name `srv-dadabif…hibernate`; both lastSeen 11-30;
live prod = VPS Coolify since 11-16) — A8-retirement tie-in, no new board row (already covered
by the standing Render/Neon retirement line). KORALINK-API-1T = staging SMS-off by design.
Web: payment `payment_failed_terminal` "probe" ×12/6 = OUR OWN E2E probes (t741 artifacts),
expected. `Failed to fetch :8443` ×20 = funnel flake, known. No P0/P1.

**Audit lane:** FIX-before-HUNT clean — 0 un-fixed confirmed findings across
/home/ubuntu/audits/koralink/run-3..5. HUNT skipped (rotation would be api-tenant;
quota better spent on the build; fixes-clear condition met but budget guard applies).

## Gates 1-3 — Program design (compact, single doc)

### Item 1 (primary): P2-455 — Player announcements view (broadcast history in the bell)

**Problem:** ops broadcasts reach players ONLY as feed/bell rows mixed into the stream;
no drill-down, no history beyond the first screenful; long-ago announcements scroll away
forever (feed is ranked by recency×relevance, not chronological per source).

**User story:** as a player, I open the bell, switch to "Announcements", and see EVERY
broadcast I've received (paginated), with the full body readable — not clamped to 3 lines.

**Scope:** IN — `GET /users/me/notifications` gains `verb=broadcast` (server-filtered,
additive predicate on the EXISTING directed query; same auth, same shape); bell sheet gains
a 2-tab segmented control (All / Announcements) + expanded (unclamped) broadcast bodies in
the announcements tab. OUT — per-broadcast thread pages, push-history persistence
(broadcast_deliveries ledger stays admin-only), admin changes, new tables.

**Contract (Gate 3 checklist):**
- API: `getNotifications(userId, page, perPage, verbFilter?: 'broadcast')` — when set,
  queryFeed adds `AND a.verb = 'broadcast_sent'` and the count query adds the same;
  response shape UNCHANGED (`{ items, total, hasMore }`).
- Unknown `verb` values → 400 (whitelist the single supported value; no silent ignore).
- Hook: `useNotificationsFeed(view: 'all' | 'broadcasts')` — queryKey carries the view,
  so tab switches never read each other's cache.
- i18n: `notifications.tabAll`, `notifications.tabAnnouncements`, `notifications.announcementsEmpty`,
  `notifications.announcementsEmptyDescription` — EN+AR, leaf parity.
- 5 UX states: inherit the sheet's existing loading/error/empty/offline-note/load-more
  machinery per tab (announcements empty state gets its own copy).
- a11y: tabs as buttons with `aria-pressed`, role=status preserved.

**Slice plan:** S1 API filter + spec pins → S2 PWA hook param + segmented tabs + expanded
rows + i18n + tests → gates → PR.

### Item 2 (secondary, same-lane hardening): admin broadcasts offline guard

`useOnline()` guard mirroring venues/page.tsx:38: block composer submit + drill-down while
offline with the standard message; surfaced states already exist. Tiny diff, rides the same
PR? NO — different app; separate commit on the SAME lane branch is fine (one PR, two
commits, both admin-lane). Actually: one PR spanning apps/api + apps/player-pwa + apps/admin
is normal for this repo's cross-cutting lanes (precedent: PR #353 admin+API). Keep one PR.

### Item 3 (docs): stale comment fix `partner.controller.ts:63` — one-line comment correction
(Reviewer A real MINOR; comment-only, rides the PR).
