# Run #294 — P2-482 DM (personal message) photos — Gates 0–3 compact

## Gate 0 — Retrospective (area audit)
- Cycle area: DM surface (`personal_messages`, conversations module, media module, PWA messages page).
- Recent commits on the touched files: 0066 chat attachment (run #275, PR #385 family), P2-227 send
  hardening (run #149), P2-224 offline DM queue (run #160s), P2-483 chat lightbox (run #285).
- Reviewers A+B (glm-5.3-flash, run #294): **PASS** — zero CRITICAL/IMPORTANT. Three verified MINORs
  recorded as pickup-lane rows (not drive-by fixed): (1) admin `addMessage` doesn't bump
  `disputes.updated_at` (SLA clock vs admin-reply consistency, disputes.service.ts:375);
  (2) media.service venue-image writers stamp `updated_at: new Date()` inline instead of
  `withTimestamp` (:162,:683 — behaviorally equivalent, style only); (3) DM sendMessage returns the
  tx-inserted row + out-of-tx sender view (contract nit; canonical shape for this surface).
- Claims≠facts re-verified parent-side: all three MINORs read REAL in source.
- Run #293 claims VERIFIED by Reviewer B + parent: PR #420 withTimestamp covers all 4 dispute-row
  write paths; admin disputes UI renders the evidence timeline (visibility via SLA sort/sweep).

## Gate 1 — Product spec
- **Problem**: DMs are text-only; match-lobby chats carry photos (run #275) but 1:1 conversations
  cannot — users share venue/photo context in DMs and today must fall back to text descriptions.
- **User story**: As a player, I can attach a photo to a DM (or send a photo-only DM), see it in the
  thread bubble, tap it for a full-screen view, and my photo sends survive a network drop exactly
  like text sends (queued + replayed idempotently).
- **IN**: upload (3 MB, JPEG/PNG/WebP magic-byte sniffed), managed `/media/dm/<conversationId>/<sha256>.<ext>`
  path, participant-gated upload + serve, per-conversation 100-object cap (409 `DM_UPLOAD_CAP`),
  bubble render + graceful unavailable state, lightbox (loading/error/full states, z-[85] band,
  mirrors P2-483/2-502), offline-queue carriage of `attachmentPath`, orphan reaper LEG C,
  export-v2 truth (attachment paths ride the existing row export), i18n EN+AR, a11y labels.
- **OUT**: DM photo moderation/scan (P2-476-class, owner-gated), blob persistence across reload
  (browser constraint; the managed path renders after reload), photo compression client-side,
  existing-message edit/delete.

## Gate 2 — Architecture
- **DB**: migration `0067_dm_message_attachment` — additive `personal_messages.attachment_path varchar(255) NULL`
  (mirror of 0066's match_messages column; no FK by design — object lives in SeaweedFS; null = text-only).
- **API**: `storage.service.ts` gains the `dm` surface: `DM_PATH_RE`, `putDmImage(conversationId, buf, mime)`
  (content-addressed sha256 keys, `surface-cap` at 100 objects, typed rejections), `getDmImage`,
  `deleteDmImage`, `listDmObjects(Checked)` (listObjectsRaw kind union += 'dm'),
  `resolveManagedObject` surface 'dm'. `media.service/controller`: `POST /media/dm?conversationId=<uuid>`
  (auth; participant via ConversationsService.isParticipant; error-mapping identical to chat incl.
  409 `{code:'DM_UPLOAD_CAP'}`), `GET /media/dm/*` serve (uniform 404 on non-participant/unknown —
  never reveals existence). `conversations.service.sendMessage(userId, conversationId, content,
  clientMessageId?, attachmentPath?)`: photo-only valid, both-empty 400, path-shape 400 (DM_PATH_RE),
  **path-must-name-THIS-conversation 400** (PR-Agent r1 run-#275 parity). WS `send-dm` handler:
  `attachmentPath` in data, same guard, sendMessage passthrough (ws-gate tripwire intact).
  **Reaper LEG C**: inside `reapOrphanChatAttachments` — bucket-wide `dm/` listing (Checked),
  distinct UUID-shaped conversation ids, IN-query over `conversations`, reap prefixes whose
  conversation row is gone (hard-delete/purge cascade). CRITICAL reason DM photos need their own
  prefix: LEG B reaps `chat/<matchId>/` when the MATCH row is gone — a DM photo under `chat/` would
  be deleted within 72h of the conversation's originating match being purged, and conversation
  membership cannot be derived from a match id.
- **PWA**: `media-url.ts` `dmUrl()` (API-origin absolute, managed-shape only); `useConversations`:
  `PersonalMessage.attachmentPath`, mapMessage carries `attachment_path`, send mutation + WS emit +
  REST body + retry carry `attachmentPath`; `offline-dm-queue` `QueuedDmMessage/Delivery.attachmentPath`
  (flush replays it — upload already succeeded before queueing, managed path is stable);
  `messages/[id]/page.tsx`: hidden file input + attach button (localized aria), upload → send
  (trackEvent `dm_photo_sent`), bubble image render (blob preview while sending; managed path after),
  graceful unavailable state, lightbox overlay (z-[85], loading/error states, aria).
- **i18n** (chatSheet ns, EN+AR parity, pins auto-cover): `photoAttachLabel`, `photoUnavailable`,
  reuse existing `photoTooLarge`/`photoUnsupported`/`photoSendFail`/`photoCapReached` + lightbox keys.

## Gate 3 — Contract (exact shapes)
- `POST /media/dm?conversationId=<uuid>` (multipart `file`) → `200 {"path":"/media/dm/<convId>/<64hex>.<jpg|png|webp>","bytes":<n>}`
  · 400 invalid/unsupported/oversize · 403 non-participant (`Only conversation participants can send photos.`)
  · 409 `{"message":"This conversation already holds the maximum of 100 photos.","code":"DM_UPLOAD_CAP"}` · 503 storage unconfigured.
- `GET /media/dm/<key>` → 200 image bytes (participant) | 404 uniform (non-participant/unknown/unconfigured).
- `POST /conversations/:id/messages {content?, clientMessageId?, attachmentPath?}` → existing
  `MessageApi` + `attachment_path` field (null for text-only). Service guard order: both-empty →
  path-shape → path-conversation-match → idempotency re-read → tx.
- WS `send-dm {conversationId, content?, clientMessageId?, attachmentPath?}` — same predicate,
  sender-scoped `new-dm` echo carries the row.
- `PersonalMessage` (PWA) = existing + `attachmentPath: string | null`. `QueuedDmMessage` =
  existing + `attachmentPath?: string`.
- Storage `StoredObject` unchanged; `DM_UPLOAD_CAP` = stable code (P2-488 precedent).
- Contract checklist: mutation returns enriched row ✓ (sender view resolved outside tx, existing
  canonical shape); MessageApi can accept the JSON ✓ (attachment_path optional); adapter exists
  ✓ (mapMessage extension); no silent undefined ✓ (null default for text-only); i18n both locales ✓.

## Slice plan (Gate 4)
1. Tracer: migration + schema + storage dm surface + media upload/serve + conversations REST
   guard + DTO → build + api jest green → commit.
2. WS parity + reaper LEG C + orphan scheduler telemetry → build + spec green → commit.
3. PWA: hook + queue + page composer/bubbles/lightbox + i18n → build + vitest green → commit.
4. Suites: conversations/media/storage/reaper specs + queue/hook vitest + parity pins → PR → CI.
