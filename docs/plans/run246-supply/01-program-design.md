# Program Design — Supply-Chain Hardening Bundle (Gates 1–3)

## Gate 1 — Product Spec

**Problem.** Five dependency advisories sit on the request path or under the DB layer of a
product that is 2 weeks from a public launch (production plan: A2–A5 owner session → F7-rest
→ F8 → A6 GO). A launch with a known HIGH-severity advisory on the upload path (multer) and
on every inbound request (body-parser DoS) is a launch risk that the owner cannot see, and
that no manual QA pass would catch.

**User story.** As a player on a metered Saudi mobile connection, I upload a dispute photo and
join a paid match; my request is not rejected or dropped by a vulnerable parser; and as the
operator, the dependency tree I ship has no known HIGH advisory on the request path.

**Scope.**
- IN: `npm overrides` for multer / body-parser / qs / lodash / postcss across all four
  package.json files (root + 3 workspaces); `drizzle-orm` direct bump to ^0.45.4 in apps/api;
  lockfile regeneration; `npm audit` re-run proving the request-path advisories cleared;
  full API jest suite + migration-journal tripwire + turbo build gate.
- OUT: `drizzle-kit` bump (dead generator path), `@nestjs/platform-express` v12 major bump
  (framework migration, not a patch), dev-tooling advisories with no fixed release in our
  pinned range (P2-427 stays a row).

**Success criteria (measurable).**
1. `npm audit` in apps/api reports ZERO high/critical for multer, body-parser, qs, lodash,
   drizzle-orm.
2. `npm ls multer body-parser qs lodash drizzle-orm` in apps/api resolves to the fixed ranges.
3. `node_modules/next/node_modules/postcss` resolves to ≥8.5.12 (or is absent).
4. `npx jest src/database/drizzle-migration-journal.spec.ts src/database/drizzle-snapshot-chain.spec.ts`
   → 8/8 pass.
5. Full API jest suite green; `npx turbo run build --concurrency=1` → 3/3, zero errors.
6. A live upload probe still accepts a multipart image (multer path works after the bump).

**Open questions (Gate 2).** Does next tolerate a postcss override? Does multer 2.1.1 keep
the `limits` API shape? Does drizzle-orm 0.45.x change any query builder behavior we rely on?

## Gate 2 — Architecture

**Architecture delta:** no application code changes. This is a dependency-graph change only:

```
apps/api/package.json      overrides{multer,body-parser,qs,lodash,postcss}  dependencies{drizzle-orm:^0.45.4}
apps/player-pwa/package.json  overrides{same 5}
apps/admin/package.json       overrides{same 5}
package.json (workspace root) overrides{same 5} + existing sentry/ws pins
```

**Why overrides in EVERY package.json, not just the root:** each app's Dockerfile copies ONLY
that app's `package*.json` into its own build stage and runs `npm ci` there
(`apps/api/Dockerfile:7-8`, `apps/player-pwa/Dockerfile:5-8`, `apps/admin/Dockerfile:5-7`).
npm only honours `overrides` present in the package.json that owns the install, so a root-only
override would be invisible to the three production images.

**Files changed:** 4 × package.json + 4 × package-lock.json (regenerated) + cycle docs.

**i18n:** none — no user-facing string changes.

**Risks & mitigations.** (see 00-retro.md risks 1–3; the gates below are the detectors.)

**Descoped and why.** `drizzle-kit` (dead generator), platform-express v12 (framework major),
P2-427 dev-tooling cluster (no fixed release in-range; separate row).

## Gate 3 — Program Design (contract gate)

**No API contract changes.** The JSON shapes of every endpoint are unchanged; this cycle
changes only the resolved versions of transitive packages. The contract checklist is
trivially satisfied for API shapes, and the *behavioural* contracts are the ones that matter:

| Contract | How it is protected | Verification |
|---|---|---|
| Multipart upload accepted (avatar + dispute evidence) | `media.controller.ts` FileInterceptor + `MAX_DISPUTE_BYTES` limits | media jest suite + live upload probe |
| Drizzle query semantics unchanged for every endpoint | drizzle-orm 0.44.7 → 0.45.4 (minor, same query builder API) | full API jest suite (every service is exercised) |
| Migration journal integrity (8/8 tripwire) | hand-written journal convention, unchanged | `drizzle-migration-journal.spec.ts` + `drizzle-snapshot-chain.spec.ts` |
| Next CSS pipeline builds | postcss override on next's nested copy | `turbo run build` (PWA + admin builds) |
| Wallet ledger writes (money) | drizzle-orm bump touches the write path | wallet/disputes jest suites + live health |

**Contract verification checklist (explicit, every item shown):**
- [x] Every mutation endpoint returns a fully populated object with relations — UNCHANGED (no
      service/controller file is touched by this cycle).
- [x] Frontend types can accept the exact JSON the backend produces — UNCHANGED (no shape change).
- [x] Adapter functions exist for every API shape the frontend consumes — UNCHANGED.
- [x] No field silently undefined — UNCHANGED.
- [x] i18n keys exist in both languages for every user-facing string — UNCHANGED (0 new strings;
      en=1352 / ar=1352 parity re-verified post-install).

**Rollback (Gate C discipline — package/lock files are a Tier-C path per kanban/GATE.md):**
`git revert <squash-sha>` restores the four package.json files and the four lockfiles in one
step; then `npm ci` in the affected app restores the previous tree. No DB migration, no
schema change, no data mutation → rollback is code-only.
