# Run #241 — Audit actor search (P2-417c residual) — Gate 0 Retro + Gates 1–3

## Gate 0 — Retrospective (2026-11-29)

- **DECISIONS.md ledger read FIRST (supremacy rule):** no row constrains the audit console's
  filter surface; P2-335 date-range + P2-308 entityType narrowing + P2-318 pagination are the
  recorded contract — this slice EXTENDS the same additive filter shape, changes none of them.
- **Recent commits on the touched area:** audit-list lifted run #186 (P2-292), LEFT JOIN for
  purged actors (P2-292 rider), date-range P2-335 (PR #235 rounds), escapeLike tripwire spec.
  No drift since run #240.
- **Known debt of the exact class:** run #107/PR #87 LIKE-escape precedent — every new ILIKE
  must go through `escapeLikePattern()` + explicit `ESCAPE '\'`. Sweep applies to the NEW
  condition only; existing sites verified escaped by Reviewer A run #241 (7 sites, all clean).
- **Trap carried from run #186:** `withTimestamp` on a table without `updated_at` = live 500 —
  not applicable here (no writes to schema in this slice).
- **Admin state check (Phase 3.5 step 0):** `git status --short apps/admin` on the shared tree
  = CLEAN; admin service active; this slice touches ONE admin page + i18n + API admin module.
  No in-flight owner work to respect (verified 01:20Z run #241).

## Gate 1 — Product spec

- **Problem:** an investigator who knows only the admin's NAME cannot find their audit entries —
  the only actor filter is an exact 36-char UUID (`adminId`), which the console never exposes as
  a text field. Incident forensics ("what did X do last Tuesday") requires copying a UUID from
  another screen first.
- **User story:** as an HQ admin, I can type part of an admin's name (or phone) in the audit
  filters and see that person's log entries without knowing their UUID.
- **In scope:** backend `actor` query param (free-text, escaped ILIKE over `u.full_name` +
  `u.phone` on the existing LEFT JOIN), audit page fourth filter input (debounced 300ms, resets
  page), EN+AR i18n, jest pins for escape/composition, admin vitest pin for the key reference.
  CSV export inherits the filter automatically (P2-147 full-set contract, shared `qs`).
- **Out of scope:** sorting changes, new columns, entity_type list changes, RBAC changes
  (route stays inside the existing admin guard), search over entity_id (different surface).
- **Success criteria:** jest specs for escape/no-op/composition green; admin tsc 0 + vitest
  green; turbo build (sequential) green; key parity en=ar.

## Gate 2 — Architecture

- Data flow: AuditPage (actor state, 300ms debounce) → `GET /admin/audit-logs?actor=…` →
  `ListAuditDto.actor` → `AdminAuditListService.list()` appends ONE additive condition to the
  existing `conds[]` AND-list → same SQL shape (`COUNT(*) OVER()` untouched) → response shape
  unchanged → CSV export rides the same qs (no change needed there).
- Files changed: `apps/api/src/modules/admin/dto/list-audit.dto.ts` (+actor), 
  `apps/api/src/modules/admin/audit-list.service.ts` (+condition), a new/extended jest spec,
  `apps/admin/src/app/(dashboard)/audit/page.tsx` (+input), `messages/{en,ar}.json` (+1 key),
  `apps/admin/test/<new>` pin.
- i18n keys: `hq.filterByActor` (EN: "Search by actor" / AR: "البحث حسب المسؤول").
- Risks: ILIKE injection → mitigated by escapeLikePattern + ESCAPE (house rule, tested);
  perf → ILIKE on joined users rows limited to the audit result set's join, unchanged access
  path (audit_logs scan with LIMIT; no new full-table scan); parity drift → parity test pins.

## Gate 3 — Program design (the contract)

**Exact query contract (the ONLY change):**

```
GET /api/v1/admin/audit-logs?actor=<term>&entityType=&action=&from=&to=&page=1&perPage=50
```

- `actor` (optional, string, MaxLength 100): case-insensitive substring match against the
  ACTING admin's `full_name` OR `phone` (the JOINED users row, `u`), not the entity.
- Response JSON shape UNCHANGED: `{ "logs": [ { id, admin_id, action, entity_type, entity_id,
  before, after, ip, created_at, admin_name } ], "total": <int>, "page": <int>, "perPage": <int> }`.
- SQL condition appended when actor present (additive AND, never short-circuits):
  `AND (u.full_name ILIKE '<escaped>%…%' ESCAPE '\' OR u.phone ILIKE '<escaped>%' ESCAPE '\')`
  where `<escaped>` = `escapeLikePattern(term)`.

**TypeScript signatures:**

```ts
// dto/list-audit.dto.ts
@IsOptional() @IsString() @MaxLength(100) actor?: string;

// audit-list.service.ts (unchanged signature)
async list(dto: ListAuditDto): Promise<{ logs: Array<Record<string, unknown>>; total: number; page: number; perPage: number }>
```

**Frontend:** `actorQuery` state (debounced from `actor`), `qs.set('actor', actorQuery)` only
when non-empty; input mirrors the action input (`type="search"`, `aria-label={tc('filterByActor')}`).

**Contract checklist:** every mutation untouched (read-only slice) ✓; response shape unchanged
so no adapter changes ✓; i18n keys EN+AR both added ✓; no field silently undefined (optional
param, absent = no condition) ✓.

## Gate 4 — Status

| Gate | Status |
|------|--------|
| 0 | ✅ done (autonomous) |
| 1–3 | ✅ this doc |
| 4 | in progress (zeroshot lane authored; parent re-gates) |
