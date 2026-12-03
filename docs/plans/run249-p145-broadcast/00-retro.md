# Run #249 — Gate 0 Retro: P1-45 Admin push composer (D-20261202-01)

## Area audit
- **Worker request row (step-0, LAUNCH-FIRST):** D-20261202-01 — "Build P1-45: admin push composer,
  Admin plus venue-owner scoped to their venue roster, with moderation guardrails and rate limit."
  The underlying owner decision is **D-20261106-06** ("Admin plus venue-owner scoped" — DECISIONS.md),
  26 days old with no build. Board row P1-45's stale premise text ("needs owner input on WHO may
  broadcast") is ANSWERED by that decision — this cycle re-scopes the row to the decided scope.
- **Ledger check (DECISIONS.md read first):** no row contradicts the composer. D-20261106-06 IS the
  owner decision; guardrails (moderation-safe categories, caps) are factory-decidable mechanics.
- **Prior art in tree:** notifications.service `sendPushToUsers` (:249) with per-user push_muted +
  quiet-hours + per-category mute gates already enforced; web-push VAPID live on staging (keys in
  apps/api/.env); web-push `category` payload field (P0-5); bell feed is verb-driven via
  DIRECTED_VERBS + ACTIVITY_VERB_META (activities.service, icon+i18n maps in NotificationSheet).
- **Recent commits:** PR #329/#330/#328 dispute-evidence + dev-login hardening — all money/authz
  lanes, no overlap with notifications. fix:feat ratio healthy (runs #246-#248 mostly feat rows).
- **Admin console:** clean tree (Phase-3.5 step-0 check passed); NotificationCenter exists;
  rbac.ts SECTION_BY_ROLE = Admin(HQ tabs) / VenueOwner(partner.* tabs); i18n ar.json+en.json.
- **Tech debt observed (NOT fixed this cycle):** Reviewer A #249 MINORs — media.service
  list/delete helpers duplicated (~15 lines), cap-error string-matching across layers, sha256
  regex duplicated 2×. Boarded as one P2 consolidation row; no drive-by refactor.

## Scope decision
- Migration 0062 (`ALTER TYPE ActivityVerb ADD VALUE IF NOT EXISTS 'broadcast_sent'`) — code +
  migration land in the SAME commit; hand-written .sql + journal entry + prevId-linked snapshot
  copy (0060 precedent). **db:migrate on the LIVE staging DB only AFTER build+tests green** and
  after the squash-merge (migration-before-merge discipline; value is additive/idempotent,
  IF NOT EXISTS; never USED later in the same migration).
- No launch flags touched (worker constraint respected); push delivery honors existing user prefs
  (muted/quiet-hours/per-category) — no new opt-out surface needed.

## Full-stack connectivity plan (Gate-0 checklist)
- Store→Page: admin composer is a NEW page under (dashboard); admin auth store already populates.
- Hook→API: new useBroadcast hooks call /admin/broadcasts + /admin/broadcasts/venue; apiFetch used.
- Page→User: every control wired (audience select, title/body inputs, submit with confirmation).
- Database→API: activities row (verb=broadcast_sent) surfaces via existing bell query — DIRECTED_VERBS
  + VERB_META + useFeed union + icon/i18n maps ALL extended (the run-#201 blank-row lesson).
