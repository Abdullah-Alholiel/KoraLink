# Run #279 — Storage list signal + typed upload rejects (storage.listing-signal)

## Gate 0 — Retro (target area)
- P2-485 (run #277) converted `putChatImage` bare throws to `StorageUploadRejectedError`.
- P2-484/P2-479 reapers rotate candidate windows and signal `listed:false` on list failure.
- GAP (Reviewer A #279, parent-verified): `listChatObjects`/`listDisputeObjects` fail-open to
  `[]` (storage.service.ts:717 / :560), so the reapers' `listed:false` outage signal is DEAD
  code — a persistent SeaweedFS read outage silently skips every prefix forever. Same lister
  feeds LEG B (match-gone sweep) where `[]` = "no candidates" (false clean).
- GAP 2: `putVenueImage`/`putAvatar`/`putDisputeAttachment` still throw bare `Error` on
  CLIENT-INPUT conditions → surface as 500s (P2-485 fixed exactly this on putChatImage).

## Gate 1 — Scope
- Make both listers report listing success/failure WITHOUT changing their fail-open contract
  for existing callers: add optional `{ listed }` result accessor — minimally invasive shape:
  return type stays an array (all existing call-sites unchanged), but expose the per-call
  listing status via a SECOND out-param convention: `listChatObjects(prefix, onMeta?)` is
  churn-heavy; instead add two NEW narrow methods used by the reaper:
  `listChatObjectsChecked(prefix): Promise<{ listed: boolean; objects: Row[] }>` and
  `listDisputeObjectsChecked(prefix)` — wrappers that flip the internal catch into
  `listed:false` while `list*Objects` keep their legacy fail-open behavior (upload paths and
  cap counters keep their existing semantics; zero risk to P1-3/P2-331 surfaces).
- Reaper updates: `reapChatPrefix` + dispute sweep + LEG B use the Checked variants;
  `listed:false` → existing Sentry/log signals now actually fire; LEG B `!listed` → warn +
  skip window (never treat an outage as "no candidates").
- Also fix the silent `if (!res.ok) break;` inside both listers: a non-OK page aborts to
  partial rows; Checked wrappers must treat any `!res.ok` as `listed:false` too.
- Typed rejects: `putVenueImage`/`putAvatar`/`putDisputeAttachment` bare `Error` throws →
  `StorageUploadRejectedError` with existing codes ('bad-request-input' / 'invalid-id' per
  the P2-485 pattern). Spec pins for each.
- OUT: dispute reaper outage ALREADY logs `sweep failed` only on throw — wire the same
  `listed:false` → warn+Sentry shape as chat; no scheduler changes.

## Gate 2 — Architecture delta
- storage.service.ts: internal `listObjectsRaw(prefix, kind)` shared by legacy fail-open
  methods + new Checked wrappers (`{ listed, objects }`). No signature changes on legacy
  methods → all existing callers/specs untouched.
- media.service.ts: reapers consume Checked; dead signals become live; new warn line.
- No DB, no API surface, no i18n.

## Gate 3 — Contract
- `listChatObjectsChecked(prefix)` → `{ listed: boolean; objects: {key,uploadId,lastModified}[] }`
  - listed=true ⇒ every page answered ok (or bucket empty); listed=false ⇒ at least one
    page !ok OR transport throw. `objects` = whatever parsed before failure (reaper ignores
    objects when listed=false — skip, never delete from a partial list).
- Same for `listDisputeObjectsChecked`.
- putVenueImage: empty body → StorageUploadRejectedError('bad-request-input', …) (was Error).
- putAvatar: same. putDisputeAttachment: invalid id AND empty body → ('bad-request-input', …)
  (matches the P2-485 vocabulary exactly — 'invalid-id' would add a union member for zero
  consumer benefit; the 400 mapping branches on bad-request-input across all four surfaces).
- Checklist: [✓] no mutation endpoints touched [✓] legacy return shapes unchanged
  [✓] typed errors reuse existing class+codes [✓] no i18n keys needed.
