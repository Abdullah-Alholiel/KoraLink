# Run #264 — Gate 0 Retrospective + Program Design

**Date:** 2026-12-10 (01:17Z fire, cron 03ed02bc8d04) · **Rotation:** 264 % 4 = 0 → PWA screens + design lens
**Mode:** autonomous (cron runbook). Owner absent; reversible-only decisions recorded here.

## Gate 0 — Retrospective

### Recent merges audited (area: PWA screens / calendar feed / release tooling)
- PR #365 `4ee7f3aa` (P2-460): release-verify §7 VAPID bake check + §6 CORS sed parse. KC-11 probed
  green THIS run (exit 0, push-key prefix found in chunk 8624, CORS `<none>`) → **known-checks
  close-out: KC-11 → ok**.
- PR #364 `b86a8b3b` (P2-455): announcements tab + verb filter + admin offline guard. Reviewer A/B
  cross-check this run confirmed both sides (rows+COUNT filtered; unknown verb → 400 at
  activities.controller.ts:44-48; Reviewer B's "silent unfiltered" claim REFUTED by code read).
- PR #360/#361 (P2-446): calendar subscribe feed + privacy guards. Residual polish = P2-457, built
  this run (below).
- Tech debt touchpoint: clubs/[id] page inlines a verbatim FloatingCta copy (run #264 A-MINOR-1) —
  fixed in this cycle (pure dedup, no behavior change).
- fix:feat ratio healthy (recent cycles: features with PR-Agent-driven fixes on-branch, no
  reactive fix loop).

### Sentry triage (24h)
No new actionable signature. All groups = previously-dispositioned classes:
- KORALINK-API-1C/1F: dead-Neon quota noise (A8 retire pending) + push-subscription sweep on the
  same dead DSN.
- KORALINK-API-1X/1Z/1W: transient localhost PG CONNECT_TIMEOUT blips in scheduler ticks (5
  events/24h; journalctl -p err over 5h = zero entries).
- KORALINK-API-20: predates PR #359 fix (already live-verified run #260).
- koralink-web: probe noise (payment_failed_terminal probes, Failed-to-fetch ×20 from Tailscale
  funnel-down state; funnel :9450/:8443/:10000 still down per OWNER-QUEUE snapshot — owner item).
**Disposition:** MINOR / no new board rows. Pino error logs clean across all three services.

### Worker-request census (step 0)
All sampled WORKER-request rows verified BUILT in code: D-20261114-02 (mailer port, run #207),
D-20261115-03 (keep-warm createRequire), D-20261121-01 (GIT_SHA trio + dev-login guard),
D-20261121-06 (atomic backup tmp/mv/trap), D-20261122-04 (PRs #241/#290, launch condition 6 DONE),
D-20261122-05 (PR #288 webhook). No unbuilt worker request found; polish pick is legitimate.

## Gates 1-3 — Product/Architecture/Program Design (compact)

### Problem (P2-457)
`CalendarSubscribeRow` (My Games) resets to the OFF state on every mount: a subscribed user sees
"Copy link" as if no feed exists; the enable API is throttled 3/min so re-taps burn quota; the
hint text never changes after enable (no discoverable way to get the URL again); Subscribe/Revoke
fail toasts say "check your connection" even when the device is offline. Reviewer B #261 P2 + new
findings (aria-pressed missing on state buttons; generic fail copy) fold into this row.

### User story
As a subscribed player, when I open My Games I see the feed is ON, can re-copy the link (or view
where to find it without printing the capability token), and revoke — with truthful, classified
error copy in EN+AR.

### Scope
IN: GET status endpoint; mount-state restore; state-bearing hint after enable; in-app view of the
webcal host label WITHOUT rendering the capability token; aria-pressed on the enabled-state
buttons; classified offline copy (error-classify + errors.* i18n); EN+AR parity pins.
OUT: ICS format changes; token rotation; per-match ICS export; admin surface; API contract changes
to POST/DELETE semantics.

### Architecture delta
- API: `GET /users/me/calendar-token` → `{ enabled: boolean }` (auth guard + 30/min read throttle;
  deliberately NEVER returns the token — capability URL stays copy-only, honoring the P2-446
  design: "returned ONLY here [POST] and never logged").
- PWA: `CalendarSubscribeRow` — mount status fetch; `aria-pressed={enabled}` on both enabled-state
  buttons; enabled hint text swaps to the re-copy hint; "in-app view" = link row opens the phone's
  default handler via `https→webcal` swap on a DISPLAY host (no token rendered/logged); errors
  classified via `classifyError` + `errors.*` keys.

### Contract (Gate 3 checklist)
- [x] GET returns `{ enabled }` only — no token, no feedUrl in the status response (JSON shape
  pinned in spec).
- [x] POST/DELETE shapes unchanged (existing spec pins stay green).
- [x] Frontend type `CalendarTokenStatus = { enabled: boolean }` matches exactly.
- [x] Adapter: none needed (leaf field consumed directly — no new API shape adapter).
- [x] i18n keys exist in BOTH locales before build (parity pin in the test).
- Observability: no new error paths (client classification only); API adds a trivial read —
  covered by existing request logging.
