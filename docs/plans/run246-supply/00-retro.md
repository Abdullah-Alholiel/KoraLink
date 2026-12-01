# Factory Run #246 — Supply-Chain Hardening Bundle (Gate 0)

**Cycle:** run246-supply · **Lane branch:** `lane/run246-supply` · **Date:** 2026-12-01
**Item:** P2-421 + P2-422 + P2-425 + P2-426 + P2-427 in ONE change (P1 supply-chain bundle)

## Baseline audit (Gate 0)

Strix run `koralink-src_a28e` (2026-11-30) reported 56 findings. The parent verified each
one against the actual lockfiles + `npm audit` (claims ≠ facts). Real vs phantom:

| Advisory | Installed (verified in lockfiles) | Exposure | Verdict |
|---|---|---|---|
| multer 2.0.2 | `package-lock.json` + `apps/api/package-lock.json` → 2.0.2 | **request path** — `FileInterceptor` on avatar + dispute-evidence upload | REAL, P1 |
| body-parser 1.20.4 | root + api lockfiles → 1.20.4 | **every inbound request** (via @nestjs/platform-express) | REAL, P1 |
| qs 6.14.3 | root + api lockfiles → 6.14.3 | request path (query parsing) | REAL, P1 |
| lodash 4.17.21 | root + api lockfiles → 4.17.21 (api); pwa/admin → 4.18.1 | transitive of @nestjs/swagger; not imported by app code | REAL dep, unexercised vector |
| postcss | hoisted 8.5.26 (fixed) BUT `node_modules/next/node_modules/postcss` → **8.4.31** in root + pwa + admin lockfiles | build-time CSS parse of authored CSS | REAL (nested copy), P2 |
| drizzle-orm 0.44.7 | `apps/api/package.json:45` `^0.44.1` → installed 0.44.7 | **the DB layer under every endpoint** | REAL dep; CVE vector (dynamic SQL identifiers) NOT exercised — zero `sql.identifier`/`getTableName` in src |
| ajv / js-yaml / uuid / brace-expansion / serialize-javascript / handlebars / glob / tmp / picomatch / minimatch | dev + build tooling only | never parses untrusted input on a request path | LOW priority (P2-427) |

**Scan-hygiene lesson applied (run #245):** the rsync excludes `node_modules` from the source,
but a stale install survives inside the snapshot → Trivy reports phantom versions. This run's
snapshot had `node_modules` explicitly `rm -rf`'d after the rsync, so the version map above is
read from the repo lockfiles, not from the scan.

## Scope decision

The five request-path / DB-layer advisories are fixed in ONE change (one `overrides` block,
one install, one audit re-run) rather than five separate lockfile churns. The dev/build-time
cluster (P2-427) rides in the same change because it is the same `overrides` mechanism —
`ajv`/`js-yaml`/`uuid` are NOT overridden here: they have no fixed release yet for the exact
range we pin, and forcing a major bump risks the Nest CLI chain. They stay a P3 row.

**Out of scope (deliberately):**
- `drizzle-kit` — NOT bumped. `drizzle-kit generate` is a DEAD path on this VPS; the
  hand-written `.sql` + journal convention is the only working migration path. Bumping
  drizzle-kit would change the journal format without a working generator to regenerate it.
- `npm audit fix --force` — it wants a semver-major `@nestjs/platform-express` bump to 12.x,
  which is a framework major bump (Nest v11 → v12 migration), not a supply-chain patch.
  The `overrides` route gets the same security fix without the migration.
- `postcss` hoisted copy — already 8.5.26 (fixed). The override targets next's NESTED copy.

## Risks

1. **multer 2.0.2 → ≥2.1.1** is a semver-minor within v2. The API uses `FileInterceptor` with
   `limits.fileSize` (load-bearing per PR #170). The multer v2 line keeps the same API; the
   media jest suite + a live upload probe are the verification.
2. **drizzle-orm 0.44.7 → 0.45.4** is a semver-minor but touches EVERY query. The
   migration-journal tripwire (`drizzle-migration-journal.spec.ts` +
   `drizzle-snapshot-chain.spec.ts`, 8 tests) plus the full API jest suite is the gate.
3. **postcss ≥8.5.12 on next's nested copy** — next pins its own postcss. An override forces
   next onto 8.5.x; if next's CSS pipeline depends on 8.4 internals the PWA build fails.
   The turbo gate is the detector (and the PWA build is the surface that exercises it).
