# Cutover Session Sheet — one page for the owner's A2–A5 session

> **★ HISTORICAL — the A2–A5 session ran 2026-11-16; the planned restore was NOT
> executed (owner decision 2026-11-29, the live database was a superset of the dump).
> Keep for the record and for rollback archaeology only. NEVER run the restore steps
> against the live `koralink-prod-pg`. Current truth: the STATUS block at the top of
> `docs/plans/prod-on-vps.md` and the promote runbook
> `docs/plans/environment-segregation/runbooks/promote-flow.md`.**

**Purpose:** the paste order, env NAMES (values are owner-pasted — the factory never
holds prod credentials), health URLs, and the in-session approvals. Companions:
`docs/plans/prod-on-vps.md` (full plan + rollback table),
`docs/plans/cutover-flip-checklist.md` (the single-commit shopping list),
`scripts/a2-preflight.sh` (pre-session restore drill).

**Restore basis:** `~/backups/koralink-prod-preserved/koralink-prod-20261120-032325.sql.gz`
(12,087 bytes). Live Neon is quota-dead — NO dump happens during this session.
**Writes after 2026-11-20 03:23Z are lost — owner accepts.**

## Before sitting down
1. `bash scripts/a2-preflight.sh` — proves the full restore+migrate path in a throwaway
   PG17 container (exit 0 = drill green).
2. Skim `docs/plans/cutover-flip-checklist.md` §3/§4 so the env names below are familiar.
3. Have ready: Cloudflare Turnstile keys, Brevo key+sender, VAPID trio, Moyasar keys,
   Sentry DSN, Unifonic creds — whatever is being carried into Coolify.

## Paste order (A1 → A6)

| Step | What | Owner does | Verify |
|---|---|---|---|
| A1 | Blueprint go | "go" in chat (or amendments first) | — |
| A2 | 3 Coolify apps + `koralink-prod-pg` | Create from §2/§3 settings; paste env NAMES below; memory cap `--memory=1g --memory-swap=2g` on prod-pg | containers `Up (healthy)` in Coolify UI |
| A4 | Restore + reconcile | Restore the PRESERVED dump (strict mode, §4 step 2), run `scripts/neon_journal_reconcile.py`, then `MIGRATE_DATABASE_URL=<prod-pg-uri> node scripts/migrate-vps.mjs` (0059→0061; recount at restore) | 32 relations in `public`; journal = repo head; helper prints N/N |
| C4 | Point api at prod-pg | Set api-app `DATABASE_URL` → prod-pg container URI; restart | health 200 + one authed PWA smoke |
| A5 | sslip URLs | Confirm exact host forms `curl -I`; repoint/remove stale demo route | `scripts/release-verify.sh` all-ok on sslip URLs |
| A6 | Public go-live | Announce/demo on sslip URLs (only after A5 green + OTP rate-limit review scheduled) | owner manual pass |

Later (not this session): **A7** offsite backup target + retarget nightly (C7),
**A8** 2-week retirement of Render/Vercel/Neon + keep-warm (C8).

## Env names (values owner-pasted; no secrets in this sheet)

**api (Coolify env):** `DATABASE_URL` (→ prod-pg) · `NODE_ENV=production` ·
`TRUST_PROXY=1` · `TURNSTILE_ENABLED` + `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`
(real keys — staging dummies boot-fail in prod) · `DEV_LOGIN_ENABLED=false` ·
`COOKIE_SECURE=true` · `EMAIL_PROVIDER=brevo` + `BREVO_API_KEY` + `BREVO_FROM` ·
`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` ·
`MOYASAR_*` pair (see flip-checklist §4.5 for live-vs-sandbox posture) ·
`SENTRY_DSN` · Unifonic creds · `WALLET_TOPUP_ENABLED` per owner.

**player-pwa:** `NEXT_PUBLIC_API_URL` (→ api sslip host) · `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
(same public key as api) · `NEXT_PUBLIC_POSTHOG_KEY` (empty unless wanted) · other
`NEXT_PUBLIC_*` parity with the prod Vercel project (owner exports current values).

**admin:** same parity discipline as player-pwa (`NEXT_PUBLIC_*` re-baked).

## Health URLs (after A5)

- API: `https://api.145241109.213.sslip.io/api/v1/health` → `{"status":"ok",...,"commit":"<cutover SHA>"}`
- PWA: `https://app.145241109.213.sslip.io` → 200
- Admin: `https://admin.145241109.213.sslip.io` → 200/307 (auth redirect = alive)
- Gate: `scripts/release-verify.sh <api> <pwa> <admin> <EXPECTED_SHA>` all-ok.
  ¹ exact sslip host form pinned in prod-on-vps.md §2 note — CONFIRM with `curl -I` (A5).
