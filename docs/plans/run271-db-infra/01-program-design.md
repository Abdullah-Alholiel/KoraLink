# Run #271 — Program Design (compact; docs+script+proof run)

## Item A — D-20261213-01: one-source v4 pin line (Gate 1-3 collapsed: docs/script only)
**Problem:** the release pin lives in 4 hand-edited surfaces (sitting sheet, production plan §5,
OWNER-QUEUE, PR #341 body) and has gone stale after every refresh (3×). The owner at the sitting
reads a stale pin.
**Design:** `scripts/print-v4-pin.sh` prints exactly one line:
`v4 pin: <short-sha> (<ahead> ahead of main, staging tip <short-sha>)` computed LIVE from
`git rev-parse origin/release/v4-rc origin/staging` + `git rev-list --count origin/main..origin/staging`.
The sheet's step 1 instructs running it. Factory refreshes the 4 surfaces ONLY when new CODE merges
(docs-only rides the next code pin, per the run directive).
**Contract:** script output = one line, exit 0; no prod command; repo-local surfaces only.
**Done-when:** script committed; the four surfaces carry the current truthful numbers with a
pointer to the script as the live source; the script's printed line matches them.

## Item B — D-20261213-02: 0-SAR booking proof on staging (EN+AR)
**Problem:** free invite beta (pitch rate 0 + fee 0) works only by code reading
(matches.service.ts:1877,2320); never walked end-to-end by a real client.
**Design:** live E2E on staging: seed/verify a venue+pitch at rate 0 → create match as seed host →
join as a second seed player → verify EN and AR screens (zero-cost copy renders; no payment sheet)
→ record steps + screenshots in
`/home/ubuntu/projects/life-os/readiness/rehearsal-20261213/RESULT.md`.
**Blocks policy:** fix any blocker < 1 run sized; else board it (worker rule).
**Done-when:** rehearsal file + screenshots + result line (success or boarded blocker).
**Money safety:** 0 SAR only — no card, no topup, no live keys touched.
