# Run #307 — P2-532 Program Design (Gates 1–3 compact)

Board row: P2-532 (Reviewer B run #305, parent-verified). Board row P2-530's sibling pattern
(topups date-range + full-filtered CSV) is the established precedent — P2-532 completes the
drill-down half of the same ops-parity story.

## Gate 1 — Product spec (compact)

**Problem**: the broadcast delivery drill-down (a) silently truncates at 2000 rows — an audience
larger than 2000 shows `total` > rows with no paging and no export, so a launch-scale broadcast
cannot be reconciled; (b) has no CSV export, unlike the audit and topups money pages.

**User story**: as an HQ operator, after sending a broadcast I open the drill-down, page through
every recipient (or jump to the failed ones via the status filter), and export the FULL filtered
set to CSV for offline reconciliation — the exported rows always match the filter in force.

**Scope IN**: drill endpoint pagination (page/perPage/clamp, truthful hasMore), drill panel pager
UI (shared Pagination), drill CSV export button (full filtered set via the shared export hook),
i18n EN+AR, spec pins.
**Scope OUT**: no change to the 5/hour compose throttle, the ledger counters (P2-513, already
truthful), the status-filter semantics, the partner-broadcasts surface, the compose form.

**Success criteria**: junk `?page=abc` → 200 with defaults; perPage clamps >100 → 100; export
delivers CSV whose row count equals the filtered total; 5-UX states preserved (loading/error/
empty/offline); i18n parity intact.

## Gate 2 — Architecture (compact)

```
Admin broadcasts page (drill panel)
  ├─ loadDeliveries(id, status, page)  → GET /admin/broadcasts/:id/deliveries?status&page&perPage
  ├─ <Pagination page perPage total onPage/>   (shared component, common.* i18n)
  └─ Export button → runFullExport (use-export-feedback) → fetchAllForExport walks
       the SAME endpoint page 1..N at perPage=100 (cap 10k) → exportCsv → ExportFeedbackNote
API broadcasts.controller.listDeliveries → broadcasts.service.listBroadcastDeliveries
  ├─ parseIntParam (P2-473 helper) guards page/perPage (junk → defaults)
  ├─ OFFSET/FETCH + ORDER BY (status-rank, full_name, user_id tiebreaker) → deterministic pages
  ├─ envelope { items, total, page, perPage, perPageApplied, hasMore }
  └─ COUNT query unchanged (total = filtered total)
```

Files changed:
| File | Change |
|---|---|
| apps/api/src/modules/notifications/broadcasts.service.ts | listBroadcastDeliveries gains page/perPage + offset/limit + envelope fields |
| apps/api/src/modules/notifications/broadcasts.controller.ts | page/perPage @Query via parseIntParam (whitelist stays) |
| apps/api/src/modules/notifications/broadcasts.service.spec.ts | new drill-pagination describe block |
| apps/admin/src/app/(dashboard)/broadcasts/page.tsx | drill page state, loadDeliveries page param, Pagination, export button + note |
| apps/admin/src/messages/{en,ar}.json | broadcasts ns: exportDeliveries, pageOf reuse via common ns (existing) — +1 key ×2 locales |
| apps/admin/test/p1245-broadcast-composer.test.ts | (existing suite untouched; new pins ride the page-level spec below if needed) |

No schema/migration changes. No new endpoints. Additive envelope fields only.

## Gate 3 — Program design (the contract)

### API contract — GET /admin/broadcasts/:activityId/deliveries (admin-only, unchanged guard)

Query params: `status` (unchanged whitelist: delivered|failed|skipped), `page` (default 1),
`perPage` (default 50, clamp 1..100).

Exact success JSON (copy-paste shape):
```json
{
  "items": [
    { "userId": "uuid-string", "fullName": "string|null", "status": "delivered|failed|skipped", "detail": "string|null" }
  ],
  "total": 1234,
  "page": 1,
  "perPage": 50,
  "perPageApplied": 50,
  "hasMore": true
}
```
- `total` = filtered total (COUNT over the same WHERE — unchanged query).
- `perPageApplied` = the clamped server value (100 when the client asked 500).
- `hasMore` = `page * perPageApplied < total` (computed AFTER clamp).
- Back-compat: old consumers (the current page) read only items+total → additive, safe.
- Errors unchanged: unknown status → 400; non-broadcast activityId → 404 uniform; non-admin → 403/401.

### TS signatures
```ts
// service
async listBroadcastDeliveries(
  activityId: string,
  statusFilter?: 'delivered' | 'failed' | 'skipped',
  page = 1,
  perPage = 50,
): Promise<{
  items: BroadcastDeliveryRow[];
  total: number;
  page: number;
  perPage: number;        // perPageApplied — the clamped value
  hasMore: boolean;
}>;

// controller
listDeliveries(
  @Param('activityId') activityId: string,
  @Query('status') status?: string,
  @Query('page') page?: string,
  @Query('perPage') perPage?: string,
)
// page = parseIntParam(page, 1); perPage = Math.min(100, parseIntParam(perPage, 50))
```

### Frontend hook/state contract
- `loadDeliveries(id, status, page)` — page rides the SAME fetch the pager drives; seq-guard
  unchanged (a newer request supersedes); envelope `hasMore` is display-inferred by
  `<Pagination total>` — the component takes `page/perPage/total/onPage`, no change needed.
- Export: `exportFeedback.runFullExport<DeliveriesPage, BroadcastDeliveryRow>({
  url: `/admin/broadcasts/${drill.id}/deliveries${statusQ}`,
  rowKey: 'items',
  build: (rows) => ({ columns: [user, status, detail], rows }),
})` — walker forces page=1..N&perPage=100 over the same URL (status filter rides the qs →
  exported set = filtered set).

### i18n contract (broadcasts ns, EN + AR, exact keys)
- `exportDeliveries`: EN "Export CSV" / AR "تصدير CSV"
- `exportDisabledEmpty`: EN "Nothing to export" / AR "لا يوجد ما يُصدَّر" (aria-label + title on the disabled button)
- Pager labels reuse existing `common.prev/next/pageOf` (no new keys).

### Contract verification checklist (Gate 3, explicit)
- [x] Mutation endpoints return fully populated objects — N/A (read-only change; no new mutations).
- [x] Frontend types accept the exact JSON: page adds `page/perPage/hasMore` to its response type
      (additive optional fields — old type remains valid).
- [x] Adapter functions exist for every API shape — drill rows are used raw (existing contract).
- [x] No field silently undefined: `perPageApplied` named `perPage` in the envelope (server
      returns the clamped value under `perPage` — one field, no ambiguity).
- [x] i18n keys exist for every user-facing string in BOTH locales (2 new keys ×2 files,
      parity-pinned by the existing 1011=1011 walk → becomes 1012=1012).
