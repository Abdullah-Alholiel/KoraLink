# Calendar-feed privacy guards (D-20261208-02) — Cycle Status

| Gate | Name | Status | Artifact |
|------|------|--------|----------|
| 0 | Retrospective | ✅ DONE | this doc §Retro |
| 1 | Product Spec | ✅ DONE (autonomous — worker request, reversible-only) | below |
| 2 | Architecture | ✅ DONE | below |
| 3 | Program Design | ✅ DONE | below |
| 4 | Vertical Slices | ✅ DONE | commits on lane/run261-calprivacy → PR |

## Gate 0 — Retro
Area = users module + calendar feed (built run #260, PR #360 `caecd96c` + hotfix `e5a723f7`).
Recent commits in the area are the P2-446 slice itself — no tech-debt regressions found by the
run-#261 reviewers (sweep clean; 2 unrelated IMPORTANTs = mailer URL builders, boarded separately).
The feed currently resolves its owner by token ONLY (`getCalendarFeedOwner`, users.service.ts:395):
deleted/banned/purged accounts keep serving their roster + venue address. The privacy notice
promises erasure — this is the gap the Life OS worker flagged for pre-go-v4.

## Gate 1 — Product
- Problem: after soft-delete/ban/purge, the calendar feed URL still works and leaks schedule +
  venue address to the subscribed calendar app.
- User story: as a deleted/banned user, my calendar feed must stop working immediately (uniform
  404); as the system, erasure must clear the capability token so the PDPL purge leaves nothing
  callable.
- Scope IN: owner lookup guards (deleted_at NULL + banned_at NULL), token cleared on soft-delete
  + purge; spec pins for deleted/banned/purged → uniform 404.
- Scope OUT: any other surface; no schema change (columns already exist).

## Gate 2 — Architecture
- users.service.ts `getCalendarFeedOwner`: add `isNull(deleted_at)` + `isNull(banned_at)` to the
  WHERE (lookup falls through to null → uniform 404 — existing semantics, no new error path).
- softDelete (:1218 update): add `calendar_token: null` to the set.
- purgeExpiredAccounts (:1694 set): add `calendar_token: null` to the set.
- Schema untouched; no migration. Data flow: feed controller → getCalendarFeedOwner → (null) →
  uniform 404. Behavior change = only for deleted/banned owners.

## Gate 3 — Program design (contract)
- `getCalendarFeedOwner(token): Promise<{ id: string } | null>` — signature UNCHANGED; guards
  narrow which owners resolve. Controller continues: null → 404 uniform.
- Soft-delete/purge `.set()` gains one column each — returning shapes unchanged.
- i18n: none (no user-facing copy).
- Checklist: mutation returns unchanged (no findOne involved); no field silently undefined;
  no i18n keys needed. ✓
