# Gate 0 — Retro (run #257, area: venue coords / admin venues surface)

## Context
Rotation 257%4=1 → API-modules lane. Launch-first: no production-plan F-item is buildable
(§2 burn-down complete per run #255 refresh; remaining F-items are owner sittings). Step-0
worker-request sweep (kanban/DECISIONS.md): D-20261201-01/-02 verified BUILT (SUPPORT_EMAIL
constant live at apps/player-pwa/src/lib/support-contact.ts; db-offsite-push.sh:91 placeholder
guard + ui-standards SKILL.md:584/599 P2-371 gate). Remaining unbuilt worker requests:
D-20261206-01 (signup consent record) + D-20261206-02 (uploads offsite backup) — both fresh
today, both schema/lane-sized; deferred behind the P1 board pick.

## Pick rationale
Board pressure: P2-448 (Admin/API venue coords, P1) is the highest buildable row — Reviewer B
#256 found it, parent verified (zero lat/lng refs in admin venue pages), admin tree QUIET at
step-0 (git status clean on apps/admin + partner modules, service active). It is on the launch
critical path (geo queries + the run-#256 PWA map consume venues.location; admin-provisioned
venues silently get NULL location). P2-433 fallback not needed. Notepad directive satisfied.

## Recent commits (last 3)
- a2a14634 docs(kanban): run #256 review+build
- 26dab762 feat(pwa): venue map browse on clubs screen (P2-445) (#352)
- 367202f8 docs(kanban): run #255 report

Fix:feat ratio healthy (mostly feat/docs). No tech debt introduced in the touched area.

## Audit of the exact area I'll touch
- `apps/api/src/modules/admin/venues.service.ts` update() (:163-229): audited guarded update,
  `.returning()` rowcount → 404, `withTimestamp`, findOne AFTER tx. Clean pattern to extend.
- `UpdateVenueAdminDto`: whitelist DTO (forbidNonWhitelisted on — new fields MUST be declared
  or every admin PATCH carrying them 400s).
- `apps/admin/src/components/VenueFormDrawer.tsx`: shared partner/admin drawer (endpointBase
  switch), already carries amenities/hours/images/closed-days — lat/lng extends it.
- Reviewer A #257 finding (IMPORTANT): `listFavoriteVenues` (venues.service.ts:363 comment vs
  :384-410 SELECT) drifted from its own "mirrors findNearby row shape" contract — missing
  rating_avg/rating_count/lat/lng. REAL; fold into this slice (same file, additive columns).
- schema.ts:354 `venues.location` = nullable geography — NO migration needed (column exists).

## Contract risks (Gate 3 checklist target)
- ValidationPipe forbidNonWhitelisted → admin PATCH payload must carry ONLY declared fields.
- Drizzle geography column accepts WKT strings ("point(lng lat)") — no raw SQL needed.
- Mutation contract: return `this.findOne(id)` OUTSIDE the update (existing code does).
- Admin drawer create-mode does NOT send coords (partner create is owner-gated surface; out
  of scope per Abdullah's org chart — see 01-program-design.md).

## Decision record
- Build order: P2-448 → (budget) D-20261206-01. Worker-request order respected: no older
  unbuilt request exists.
- Reviewer A IMPORTANT (favorites row drift) = same-file additive fix, rides this slice.
- Reviewer A refuted-claim note: "map dead-on-arrival / every venue NULL" is FALSE for the
  live 4 seeded venues (4/4 carry coords, run #256 + re-probed this run) — the NULL risk
  applies to FUTURE admin-created venues, which is the gap being closed.
