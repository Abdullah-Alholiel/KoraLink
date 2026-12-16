# Run #267 — Cycle: release-safety (D-20261211-02 lock fix + D-20261211-01 partial)

## Gate 0 — Retrospective (compact)

**Trigger:** two Life-OS WORKER requests landed 2026-12-11 (uncommitted in DECISIONS.md by a
sibling session): D-20261211-02 (v4 release blocker: player-pwa lock lacks leaflet) and
D-20261211-01 (sitting-sheet + release-verify gaps). Both claims parent-verified BEFORE build
(claims ≠ facts applies to workers too):

- leaflet: `apps/player-pwa/package.json:25,43` requires it; app lock had **0** hits → Coolify's
  per-folder `npm ci` fails → release would break AFTER prod migrations ran. VERIFIED REAL.
- api lock: only the spec line for cache-manager; stale `cache-manager-redis-store` where the
  tree resolves `cache-manager-redis-yet`. VERIFIED REAL.
- release-verify §3: old form printed "[ok] … (deep grep skipped)" on marker-absent → a
  wrong-API-URL bundle passed the gate. VERIFIED REAL (script read).
- PWA identity: §1 pins only the API SHA; no PWA-side identity check anywhere. VERIFIED REAL.

**Tech-debt scan of the touched area:** the release/verify chain accumulated three false-pass
shapes (§3 ok-pass, missing §8, no per-app gate) — all "verify-something-or-skip" patterns from
the promote-era scripts. Direction set by D-20261209-01: an unverifiable bake is a FAIL, not a
skip. This cycle extends that doctrine to §3 + §8 + CI.

**Recent-commit pattern:** last 15 commits are 10 fix/feat pairs from PRs #360-#371 — healthy
ratio, no reactive loop.

## Gates 1-3 — compact (single doc per runbook)

**Problem:** the v4 release path had (a) a hard build blocker (missing lock entries), (b) no CI
gate on the exact folders Coolify installs/builds from, (c) a release-verify that could pass a
wrong-API-URL bundle and had no PWA identity check.

**User story:** as the owner running the v4 sitting, the deploy either works (locks complete,
images build) or fails LOUD and EARLY (CI red, release-verify FAIL) — never silently ships a
wrong bundle after migrations ran.

**Scope:** IN — per-app lock reconcile (isolated /tmp regeneration, never in-tree), CI
workflow building the three images from Coolify's exact folders, release-verify §3 strict +
§8 PWA identity, Dockerfile GIT_SHA bake, middleware matcher bypass for .txt. OUT — sitting
sheet rewrite (life-os workspace, not the repo; ALSO deliberately deferred: the sitting flow
changes AGAIN if the owner wires GIT_SHA build args at the sitting — re-doing it now would
write a sheet that is stale by sitting time; recorded decision), admin identity probe
(parity-only residual, no probe surface exists), required-check wiring in branch protection
(owner-only GitHub UI action), prod anything.

**Architecture delta:** no app code changes except the middleware matcher regex + its test.
Dockerfile gains a cache-safe identity bake (after the expensive build step). release-verify
§3 scans up to 60 chunks for the API-base HOST (derived from arg 1, environment-agnostic) and
new §8 fetches `public/build-id.txt` with §1's retry semantics.

**Contract notes (Gate 3 checklist, condensed):**
- build-id.txt: plain SHA text, no trailing newline (printf '%s'); §8 strips whitespace anyway.
- §8 active ONLY when EXPECTED_SHA (arg 4) is set — staging keyless runs unaffected.
- §3 FAIL message names the build-variable doctrine (runtime env never reaches the bundle).
- Matcher exclusion `.*\.txt` — pinned in middleware-matcher.test.ts.
- i18n: no user-facing strings touched. Observability: n/a (probe script + CI).

## Verification plan
- `npm ci --dry-run` per app in isolated copies (Coolify's install shape) — exit 0.
- Full lane gates: API jest, PWA vitest, PWA+admin tsc, journal tripwire (8/8), sequential turbo.
- release-verify live 3-mode proof on the staging funnel: green / wrong-host FAIL / stale-SHA FAIL.
