# Cycle status — run244-dispute-attachments

| Gate | Name | Status | Approved |
|------|------|--------|----------|
| 0 | Retrospective | ✅ (compact, in 00-retro.md) | autonomous |
| 1 | Product spec | ✅ (in 00-retro.md §Gate 1) | autonomous |
| 2 | Architecture | ✅ (in 00-retro.md §Gate 2) | autonomous |
| 3 | Program design | ✅ (contract checklist in 00-retro.md §Gate 3) | autonomous |
| 4 | Vertical slices | ✅ built — turbo build --concurrency=1 exit 0; PWA vitest 192/192 files; api tsc 0; jest dispute/media/storage 419 pass | — |

## Slice 4 notes (run #244)
- PWA flow: POST /matches/:id/dispute {type, reason?} (unchanged body) → POST /media/disputes?disputeId=<id>
  per file → POST /matches/:id/dispute {type, evidencePaths}. The attachments-only follow-up appends ONLY
  the `{action:'attach', paths, at}` entry (no fabricated appeal); without paths behavior is unchanged.
- Server also checks each path's dispute segment names a dispute on THIS match (400 otherwise).
- GET /media/disputes/* is JwtCookieAuthGuard-gated (any authenticated user; per-dispute ACL on read is a
  follow-up). Cache-Control is `private` (not `public`) so shared caches never keep proof images.
- Admin <img> relies on the API session cookie reaching the API origin (same as cookie-auth fetches).
- Not done here: API service restart (worktree, not the live checkout) and `graphify update` (kept diff scoped).
