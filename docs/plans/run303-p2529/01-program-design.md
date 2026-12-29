# Run #303 — P2-529 admin wallet top-up/reconciliation surface

## Gate 0 — Retro (area audit)

Area: `apps/admin` wallet/money surfaces + `apps/api` admin module + wallet module.

- Admin has NO top-up surface at all: `grep -ril topup apps/admin/src` = EMPTY (verified this run).
  The transactions page covers refunds only; settlements covers venue payouts.
- API-side the money machinery already exists and is guarded:
  - `WalletTopupService.verifyTopup(userId, {intentId, paymentId})` — THE single credit writer
    (binding/amount/currency/replay/in-tx-flip guards; wallet.topup.service.ts:286+).
  - `WalletReconcileService.reconcileOnce()` — 5-min cron backstop (wallet.reconcile.service.ts:139+),
    P2-314 aged-out alert (Sentry warning, 951 events/24h = the documented noise-by-design posture)
    whose own message says "reconcile manually via the admin wallet view" — a view that DOES NOT EXIST.
- Reviewer B run #302 P1-2 boarded this as P2-529 (parent re-verified premise this run: still empty).
- Standing bug classes at Gate 0: no ::uuid casts (ids varchar(36)), eq(col,null) absent, money
  must reach the console as exact strings (P2-4 settlements.money-string convention — integer
  halalas → string in the service mapper, never float).
- Admin tree quiet at step-0 (Phase 3.5 ADMIN STATE CHECK passed: zero dirty admin files, no
  Abdullah in-flight work; admin svc active; dashboard routes enumerated).

DECISION (Gate 0 → build): P2-529 vertical slice on lane `lane/run303-p2529` via worktree + PR.
Rotation 303%4=3 said DB&Infra lane, but the launch-first + user-visible rule (P2-152) and the
owner-standards pick order put the only buildable user-visible board item first; DB/infra
alternatives (P2-449 tile-source P3, journal sweep) are polish-tier by comparison.

## Gates 1–3 — Program design (compact, single doc)

**Problem:** ops cannot see wallet top-up intents or act on a stuck one. The reconcile sweep's
aged-out alert instructs "reconcile manually via the admin wallet view" — that view doesn't exist.
A pending intent with real captured money has no admin-side visibility or manual resolution path
besides the player's own Try-again.

**User story:** as an Admin I open /topups, see every top-up intent (filter by status/user),
open one, and either run the global reconcile sweep or verify a specific intent with a known
Moyasar paymentId — money only ever moves through the EXISTING guarded writers.

**Hard safety property (the whole design in one line):** the admin surface adds ZERO new credit
paths — both actions delegate to `WalletTopupService.verifyTopup` / `WalletReconcileService.reconcileOnce`
verbatim, so every existing money guard (binding, amount, currency, replay, in-tx flip) is preserved.

**Scope IN:** list endpoint (+filters/pagination/sort whitelist), detail endpoint, per-intent
verify-by-paymentId (money op), global sweep trigger (money op), audit-log both ops, /topups page
(5 UX states: loading/error/empty/offline/success), drawer with verify form, RBAC section+actions,
i18n EN+AR parity, throttle pins, specs.
**Scope OUT:** creating intents from admin (player-only flow), refunds here (transactions page owns
them), editing amounts (immutable ledger), P2-528 venue-verification (owner product-shape call).

**API contract (Gate 3 — exact shapes):**
- `GET /admin/topup-intents?status=pending|credited|failed&userId=<uuid>&page=1&perPage=20&sortBy=created_at|amount&dir=asc|desc`
  → `{ items: AdminTopupIntent[], total: number, page: number, perPage: number, hasMore: boolean }`
  where `AdminTopupIntent = { id, userId, userName|null, userPhone|null, amountHalalas: number,
  amountSar: string (exact, e.g. "50.00"), currency: "SAR", status: 'pending'|'credited'|'failed',
  paymentId: string|null, createdAt: ISO, updatedAt: ISO }`
- `GET /admin/topup-intents/:id` → same shape + `idempotencyKey`; 404 unknown.
- `POST /admin/topup-intents/:id/verify` body `{ paymentId: string }` (Moyasar id regex, shared
  single-source with VerifyTopupDto) → `{ credited: boolean, intentId, paymentId, amountSar: string }`;
  rethrows the underlying ConflictException/NotFoundException/ForbiddenException shapes (admin maps
  codes → localized copy).
- `POST /admin/topup-intents/reconcile` → `ReconcileOutcome` verbatim `{ scanned, credited, skipped, failed, agedOut, expired }`.
- Both POSTs: `@Throttle 10/min` (MONEY_OP posture), `AdminAuthGuard`, audit-logged with actor.
- Sort: `whitelistedOrderBy` (created_at | amount) — unknown keys fall to default desc. SQL never
  interpolates user strings; phone display follows the platform redaction posture.

**TS signatures:**
```ts
// apps/api/src/modules/admin/topup-intents.service.ts
list(dto: ListTopupIntentsDto): Promise<{ items: AdminTopupIntentRow[]; total: number; page: number; perPage: number; hasMore: boolean }>
findOne(id: string): Promise<AdminTopupIntentRow>   // throws NotFoundException
verify(id: string, adminId: string, dto: AdminVerifyTopupDto): Promise<VerifyOutcome>
reconcile(adminId: string): Promise<ReconcileOutcome>
halalasToSarString(h: number): string // exact "50.00" — integer math only
```

**Frontend:** new `/topups` route + `topups` ConsoleSection (Admin-only) + `topup.verify` /
`topup.reconcile` actions; page = LoadingState/LoadError/EmptyState/offline-guarded DataTable +
RecordDrawer (fields + inline verify form) + header reconcile button with ConfirmDialog; api()
client only (no raw fetch — hex rule); i18n namespace `topups` (parity pinned).

**i18n keys (EN+AR, parity):** topups.title/subtitle, status.pending/credited/failed,
filter.status/filter.all/filter.user, col.created/col.user/col.amount/col.status/col.payment,
drawer.* (id, user, amount, currency, status, payment, intentKey, created, updated),
action.verify/action.reconcile/action.reconcileConfirm.title/body/confirm/cancel,
verify.paymentIdLabel/verify.paymentIdPlaceholder/verify.submit, result.credited/result.already/result.failed,
errors.notPaid/errors.terminal/errors.mismatch/errors.generic, empty, offline.

**Gate 3 contract checklist:**
- [x] Every mutation endpoint returns a fully populated object/outcome (verify returns the outcome;
      reconcile returns ReconcileOutcome; no bare `{message}`).
- [x] Frontend types accept the exact JSON (AdminTopupIntent in apps/admin/src/lib/types.ts).
- [x] Adapter functions: admin renders API rows directly (already-camelCase API shape — no adapter).
- [x] No silently-undefined field: list SELECT enumerates every column the type declares.
- [x] i18n keys exist EN+AR before merge (parity test pins it).
