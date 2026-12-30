# Run #292 — Gate 0 Retro (PWA screens rotation, design lens)

**Baseline:** origin/staging `9a129929` (run #291 tip). 2026-12-24 01:15Z fire.

## Pre-run state audit
- KC-36 + KC-37 (24h re-probes due today) — both CLOSED this run with evidence
  (see KNOWN-CHECKS.md): settings chunk byte-identical `34dbfc357d9943db` via :10000,
  admin login chunk `1b4563ee` byte-identical, `use-health-signals.test.tsx` 4/4 green,
  journal err = 0 lines ×3 services over 24h, i18n parity 1422=1422.
- Sentry 24h: nothing new (newest = 12-23 wallet-intent expiry warnings — expected
  rescuable-window expiries, warning level; 12-21 SW SecurityError legacy noise).
- Services all active; /health 200; cutover-docs grep clean; git in sync at boot.
- Strix monthly scan: NOT due (Dec 24; window = 1st–3rd).

## Reviewer findings (run #292, claims≠facts applied)
Reviewer A (code quality, PWA screens): 0 CRITICAL / 0 IMPORTANT. Hex clean.
5 MINORs — cosmetic, dispositioned as follow-ups, not boarded individually:
- bare `refetch()` promises (react-query catches internally) — `void refetch()` is the
  convention (ReceiptSheet.tsx:119); fold into future touches.
- EmailSection.tsx:74-75 + MatchChat.tsx:419 `err.message` regex/substring fallbacks —
  both documented in-file as deploy-skew fallbacks; keep under watch.
- PushSettingsRow aria-pressed pre-mount paint; unsubscribe success silent (asymmetric
  feedback) — deliberate-quiet pattern; note only.

Reviewer B (product gaps + design lens): 3 P1 + 6 P2 claimed. Claims≠facts results:
- **P1-NEW-1 (RTL centered-title regression) — REFUTED by physics.** Both header patterns
  center the box: `absolute left-1/2 -translate-x-1/2` is direction-independent (physical
  left edge + fixed rightward shift); `start-1/2 -translate-x-1/2 rtl:translate-x-1/2`
  is its logical-directional twin, producing the SAME centering. Six pages use pattern A,
  three use pattern B (settings/personal-info, all visually centered). No defect.
- **P1-NEW-2 (wallet export bare native date inputs) — VERIFIED REAL → P2-509.**
  wallet/page.tsx:528/:539 render raw `<input type="date">` on an Arabic money surface;
  MatchDetailsForm uses the DateTimeOverlayInput overlay pattern instead (locale-aware
  display row). Also the ONLY other bare date input in src (host form uses the overlay).
- **P1-NEW-3 (getDateGroup future-date → 'today') — code-shape verified, impact
  negligible** (requires clock skew; worst case = wrong divider label). Dispositioned,
  not boarded.
- P2-NEW-4 (complete-profile no explicit skip) — the avatar button IS a route to
  personal-info (hidden exit); an explicit skip is a product-shape call on the primary
  funnel → P3 row for owner visibility, not built unilaterally.
- P2-NEW-5 (offline balance note salience) — subjective; dispositioned (role=status
  present, copy correct).
- P2-NEW-6 (EmailSection hit targets) — reviewed live: the component carries aria-labels
  and min-h-hit patterns elsewhere; the specific save button claim did not reproduce as
  a regression class beyond boarded P2-101's standing sweep. Not duplicated.
- P2-NEW-7 (pre-mount disabled pill) — same as Reviewer A's MINOR (mount-gated neutral
  SSR is deliberate hydration safety). Dispositioned.
- **P2-NEW-8 (my-games stats error renders null) — VERIFIED REAL → P2-510.**
  my-games/page.tsx:157-173: `!statsError && stats ? <stats card> : null` — the whole
  stats card vanishes on fetch failure while the matches list right below uses ErrorState
  with retry (5-UX-state inconsistency, same-file idiom exists).

## Decision
Build P2-509 + P2-510 (both user-visible, PWA lane, vertical-slice sized) in one lane
worktree, separate PRs. Board P2-NEW-4 as P3. Dispositioned findings recorded here only.
