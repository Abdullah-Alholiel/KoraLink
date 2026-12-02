# Run #247 — Program design (Gates 1–3 compact)

## D-20261201-01 — One CONTACT_EMAIL constant

**Problem:** `hello@koralink.sa` is hardcoded 14× (12 message strings EN+AR + contact page const
+ API VAPID default). koralink.sa is unregistered (D-20261124-04); swapping the address must be
one edit.

**Scope:** PWA `src/lib/support-contact.ts` (NEW, `SUPPORT_EMAIL`), the 6 message keys per locale
interpolate `{email}` (ICU), contact page imports the constant, API `SUPPORT_CONTACT_EMAIL` in
`common/constants.ts` feeds the VAPID default. Out of scope: any change of the actual address
(owner decision), lawyer docs (they quote the same address by design — a swap edits them too, but
they are launch-gated documents).

**Contracts (Gate 3):**
- `export const SUPPORT_EMAIL: 'hello@koralink.sa'` — PWA lib, no side effects.
- `export const SUPPORT_CONTACT_EMAIL: 'hello@koralink.sa'` — API constants.
- Messages: `legal.privacyControllerBody2|privacyRightsIntro|privacyContactBody1|termsContactBody1`,
  `contact.supportBody2|pdplBody1` — EN+AR prose unchanged EXCEPT the literal address becomes
  `{email}` (verbatim replacement, byte-count otherwise identical). next-intl v3 renders `{email}`
  via `t(key, { email: SUPPORT_EMAIL })`; ICU name must be ASCII.
- Pages render `t(key, { email: SUPPORT_EMAIL })` for paragraph keys; other keys render bare.

**i18n:** EN+AR parity held (same keys, same placeholder count); no NEW keys.

**Tests:** `apps/player-pwa/test/lib/support-contact.test.ts` — census tripwire (exactly one
literal = the constant file), `{email}` present + literal absent in all 12 strings, contact page
imports constant + mailto uses it. Parity + truth-pin suites must stay green (they read the same
files — truth pins match prose substrings that contain `{email}` only if they quoted the address;
grep confirmed p218 truth pins do NOT quote the address... verify at gate run).

## D-20261201-02 — Offsite placeholder guard + UI-audit gate wording

**Problem 1:** `GH_BACKUP_REPO=OWNER-STEP-PENDING/create-private-backup-repo` is a DOCUMENTED
placeholder (repo header comment says 'safe: push fails loudly'), and the script's empty-check
passes because the value is non-empty — the guard must reject the placeholder explicitly with a
test (new offsite.env on a rebuilt VPS would carry it).

**Contract:** `case "${GH_BACKUP_REPO}" in OWNER-STEP-PENDING*) fail "..." ;; esac` immediately
after the empty-check (line 87), BEFORE the recipient/gh checks. Fail text tells the owner the
exact fix. Static spec pins in `db-offsite-body-builder.spec.ts` (script is a standalone .sh —
same static pattern as the binary-safety pins; ordering asserted empty→guard→recipient).

**Problem 2:** D-20261113-33 half-met — P2-371 harness exists (PR #285) but the UI-standards
wording never names it as a gate. Add one §14 checklist item + one §16 gate paragraph to the
profile skill (canonical), one §14 item to the repo copy `docs/skills/koralink-ui-standards.md`
(its copy has no §16). Proof: grep hit for P2-371 in the skill.

**Rollback:** revert the commit — script guard is 5 lines, tests are additive, docs are prose.
