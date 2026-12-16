# Run #249 — Gates 1-3 compact: P1-45 admin push composer (D-20261202-01)

## Gate 1 — Product
- **Problem:** ops (Admin) and venue owners cannot broadcast maintenance/closure notices; players
  have no channel for ops communication. Owner decided scope (D-20261106-06): Admin broadcasts
  app-wide; venue owners scoped to their venue roster only.
- **User stories:** (P0) As an Admin I compose a system-category push to all opted-in users and see
  delivery stats. (P0) As a VenueOwner I compose to users with bookings/interactions at MY venues.
  (P0) As a player I receive the broadcast as a push + bell entry with the standard mute/quiet-hours
  protections. (P1) As Admin/VenueOwner I see my recent broadcasts with sent/failed counts.
- **Out of scope:** scheduling/future sends, saved drafts, rich media, per-segment targeting beyond
  venue roster, delivery-retry queue, email channel.

## Gate 2 — Architecture
- API: `BroadcastModule`-free — composer lives in the **notifications** module (sendPushToUsers
  already there) + activities module (bell row). New controller `broadcasts.controller.ts` under
  `modules/notifications/` with two guards layers:
  - `POST /admin/broadcasts` — `AdminAuthGuard` (admin module convention) — all users.
  - `POST /partner/broadcasts` — `PartnerAuthGuard` (partner module convention) — venue roster only.
  - `GET /admin/broadcasts` + `GET /partner/broadcasts` — recent history (last 20, in-memory-free:
  read back from activities + a broadcast metadata map).
- DB: migration **0062** `ALTER TYPE ActivityVerb ADD VALUE IF NOT EXISTS 'broadcast_sent'`.
  One activities row per broadcast batch (actor=broadcaster, subject_id=null, after={
  audience,title,body,recipients,delivered,failed }) — audit stays in audit_logs via AuditService.log
  (action='broadcast.send'). No new table (YAGNI; history reads activities WHERE verb=broadcast_sent).
- Delivery: chunk sendPushToUsers(userIds, {title, body, data:{type:'broadcast'}, category:'system'})
  honoring ALL existing per-user gates (push_muted, quiet hours, category mutes). Bell row inserted
  for ALL targeted users (bell ≠ push opt-in; existing directed-verb pattern).
- Admin console: new `(dashboard)/broadcasts` page (Admin-only via SECTION_BY_ROLE 'broadcasts' new
  section) + partner portal gets a composer card on `partner.dashboard` (venue-scoped).
  rbac.ts: add 'broadcasts' to ConsoleSection + Admin list; Sidebar entry; apiFetch everywhere.
- i18n: `broadcasts.*` ns (admin en/ar), `notifications.broadcast` verb key (PWA en/ar) — parity
  enforced (1361→1372+ leaves both sides).

## Gate 3 — Contracts (exact shapes)
- `POST /api/v1/admin/broadcasts` req: `{title: string(4..120), body: string(4..500)}` → 201
  `{broadcast: {id, verb:'broadcast_sent', audience:'all', recipients: number, delivered: number,
  failed: number, createdAt: ISO}}` — recipients=bell rows written; delivered=web-push accepted.
- `POST /api/v1/partner/broadcasts` req: `{venueId: string(36), title, body}` → 201 same shape,
  `audience:'venue'` + `venueId`. 403 if the venue is not owned by the caller
  (`BROADCAST_VENUE_FORBIDDEN`). 400 `{message, error:'VALIDATION'}`-class on bad payload.
- `GET /api/v1/admin/broadcasts` → `{items: [{id, audience, title, body, recipients, delivered,
  failed, createdAt}], total}` (admin sees ALL; partner sees OWN only, same shape).
- TS signatures:
  - `BroadcastsService.sendBroadcast(actorId, actorRole, dto): Promise<BroadcastResultDto>`
  - `BroadcastsService.listBroadcasts(actorId, actorRole): Promise<BroadcastListDto>`
  - activities insert helper stays private to the service (no cross-module write).
- i18n keys (both locales): admin `broadcasts.title/subtitle/audienceAll/audienceVenue/venueLabel/
  titleLabel/bodyLabel/send/sendConfirm/sent/toastSuccess/toastError/historyTitle/historyEmpty/
  recipients/delivered/failed/charCount`; PWA `notifications.broadcastSent` + `push.broadcastTitle`.
- Contract checklist: mutations return populated result objects (not bare rows) ✓; every pushed
  payload carries `category:'system'` so per-category mutes apply ✓; partner scope verified against
  `venues.owner_id` in the SAME query that resolves the roster (no TOCTOU window) ✓; guard chain =
  JwtCookieAuthGuard → RolesGuard → @Roles (matching partner module) ✓.

## Gate 4 — Vertical slices
1. **Tracer:** migration 0062 + schema enum + DIRECTED_VERBS/VERB_META/useFeed/i18n additions +
   admin POST endpoint (all-users path) + spec. Gate: jest notifications+activities green, turbo.
2. Venue-scoped path (partner route + roster query + 403) + spec.
3. History GET (both scopes) + spec.
4. Admin console page + rbac + sidebar + i18n EN+AR + vitest pins.
5. Partner dashboard composer card + i18n + vitest pins.
6. Live E2E probes on staging (dev-login player + admin-mint needs DEV_LOGIN_ADMIN_ENABLED — if
   disabled, verify via player 403 surface + logs) + API restart after build.

## Verification gates
- `npx turbo run build --concurrency=1` zero errors; apps/api jest suites green (notifications,
  activities, new broadcasts spec); `cd apps/player-pwa && npx vitest run` green (grep 'Test Files');
  admin vitest green; migration journal tripwire 8/8; i18n parity leaves equal.
