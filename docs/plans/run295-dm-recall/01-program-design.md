# Run #295 — Program Design (Gates 1-3 compact) — DM message delete/recall + cap truth + StartLimit fix

## Problem (Gate 1)

DMs are irrevocable, and the run-#294 photo-cap copy tells users to "remove older photos" when no
removal path exists. Reviewer B run #295: both P1. User story: *As a sender, I long-press my own
delivered DM and choose Delete; it disappears for both sides (tombstone), and if it carried a
photo, the stored object is freed so the 100-photo cap reflects reality.*

## Scope

**IN:** sender-only soft delete (REST + WS broadcast `dm-deleted`), tombstone render EN+AR, stored
photo object best-effort delete on photo-message delete, cap copy truth fix (EN+AR), systemd
StartLimit placement fix (PWA/admin units), specs both sides.
**OUT (deliberately):** recipient-side delete, edit-after-send, push retraction (no server-side
primitive exists — delivered pushes are unretractable on iOS; WhatsApp/Telegram parity), admin
moderation delete (moderation hides via reports today), match_messages delete (separate surface).

## Migration 0068 (additive-only, hand-written convention)

`0068_dm_message_deleted_at.sql`:
```sql
-- Idempotent per VPS convention (re-apply safe): 0066/0067 style.
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_by varchar(36);

-- Partial index: the tombstone filter scans only deleted rows (rare) and the
-- hot paths (history/list/unread/last-message) stay on existing indexes.
CREATE INDEX IF NOT EXISTS personal_messages_deleted_idx
  ON personal_messages (conversation_id, deleted_at)
  WHERE deleted_at IS NOT NULL;
```
Statement-breakpoints between statements. Journal: idx 69, when = **live newest + 60_000**
(live newest = 1798162956688 from 0067's applied row → entry when = 1798163016688, strictly
increasing, ABOVE live newest per the elapse rule), version "7", breakpoints true,
tag `0068_dm_message_deleted_at`. Snapshot: COPY 0067 snapshot → fresh uuid4 id, prevId =
0067's id `57c67019-ef71-4d18-b69e-823291439828`. Tripwire 8/8 gates the push.

## API contract (Gate 3 — exact shapes)

### New endpoint
`DELETE /conversations/:id/messages/:messageId` → 200, `@UseGuards(JwtCookieAuthGuard)`,
`@Param('id', ParseUuidShapePipe)`, `@Param('messageId', ParseUuidShapePipe)` (pipe exists in
conversations.controller.ts imports today).

Success body (PersonalMessage, content-replaced):
```json
{
  "id": "uuid", "conversation_id": "uuid",
  "sender": { "id": "uuid", "full_name": null, "handle": null, "avatar_url": null },
  "content": "", "attachment_path": null,
  "created_at": "2026-12-25T15:00:00.000Z",
  "client_message_id": "uuid-or-null",
  "deleted_at": "2026-12-25T15:30:00.000Z",
  "deleted_by": "sender-uuid"
}
```

Errors (uniform, no existence leaks):
- Not the sender (even if participant): `403 ForbiddenException('Only the sender can delete this message.')`
- Row missing OR already deleted: `404 NotFoundException('Message not found.')`
- Not a participant / unknown conversation: existing `assertParticipant` 403 / 404 shapes
- Garbage ids: 400 from ParseUuidShapePipe

### Service method (conversations.service.ts)
```ts
async deleteMessage(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<PersonalMessage>
```
One tx: conversation-row FOR UPDATE (LOCK INVARIANT comment preserved — participant-set writes
serialize on this lock; none exist today), participant proof (403), row lookup
`eq(personal_messages.id, messageId)` + `eq(personal_messages.conversation_id, conversationId)`
(404), sender check (403), `isNull(personal_messages.deleted_at)` in the WHERE (double-delete →
0 rows → 404, never eq(col,null)), guarded UPDATE
`.set({ deleted_at: new Date(), deleted_by: userId, content: '', attachment_path: null })
 .where(and(id, conv, sender, isNull(deleted_at)))`; rowCount-or-length check (`rowCount ?? rows.length`
 — prod rowCount undefined per memory). Storage delete AFTER the tx commits (best-effort,
 non-fatal: `storageService.deleteDmImage(path).catch(() => {})` — only when the UPDATE claimed
 the row AND attachment_path was non-null). Return the updated row + sender view (tx-outside read,
 mutation contract). Never call `getDmImage` — the object may already be gone.

### Read paths — tombstone filter (additive)
- `listMessages` WHERE += `AND pm.deleted_at IS NULL`
- `listForUser` lateral last_pm += `AND pm.deleted_at IS NULL`
- unread COUNTs (both queries) += `AND pm2.deleted_at IS NULL`
- `getMyDiscussions` (users.service.ts) — all three personal branches (last_pm lateral, unread
  count) += `AND pm.deleted_at IS NULL` / `AND pm2.deleted_at IS NULL`
- `findReconcilableMessage` + sendMessage idempotency reads: UNCHANGED (a replayed send of a
  deleted message must return the tombstone, not re-insert).

### WS
- New event `dm-deleted`, payload `{ conversationId, messageId, deletedAt }`.
- Server → room `conv:<id>` after the service call; also `client.emit` so the deleter's other
  tabs sync.
- **ws-gate-coverage.spec.ts**: add `'dm-deleted'` to `EXPECTED_EVENTS` with `GATED: true`
  (server-emitted, not client-subscribed — follow the spec's existing server-event convention;
  read the spec's exact shape before editing).

## PWA contract

### Hook (useConversations.ts)
```ts
const deleteMessage = useMutation<
  { conversationId: string; messageId: string; deletedAt: string },
  Error,
  { conversationId: string; messageId: string }
>({
  mutationFn: ({ conversationId, messageId }) =>
    fetcher(`/conversations/${conversationId}/messages/${messageId}`, { method: 'DELETE' }),
  onMutate: mark local optimistic tombstone,
  onSuccess: update caches + invalidate,
  onError: revert + authored errors.* toast,
});
```
- New WS listener in the EXISTING mount effect (no new effect): `rt.on('dm-deleted', …)` →
  tombstone local + history cache rows (match by id; also match optimistic ids whose real id
  unknown → match by clientMessageId against payload when present). Unsubscribe in the same
  cleanup. Off-loop payloads (other conversation) ignored.
- `PersonalMessage` += `deletedAt?: string | null`.

### UI (messages/[id]/page.tsx)
- Own delivered messages (`mine && !m.status` or status sent): press-and-hold (~450ms timer,
  cleaned up on pointerup/leave/scroll/cancel) opens the confirm sheet; also visible via a
  long-press on photo bubbles. Sending/queued/failed bubbles keep their existing affordances
  (retry), no delete. Received messages: unchanged (report only).
- `DeleteMessageSheet` (new component, models SignOutConfirmSheet): BottomSheet z-band default,
  pull handle, header + X, red trash icon, body copy = what+why+next ("This message will be
  removed for both of you. Photos are deleted from KoraLink storage and can't be recovered."),
  red confirm CTA with isPending spinner + secondary cancel. All copy via i18n.
- Tombstone render: italic muted line — EN "This message was deleted" / AR «تم حذف هذه الرسالة»
  — replaces text AND photo render (attachment render path returns the tombstone first).
- Photo-cap truth fix: `dmPhotoCapReached` EN → "This conversation has reached its photo limit
  (100). Free up space by deleting photos you sent." AR → «وصلت صور هذه المحادثة إلى الحد الأقصى
  (١٠٠). يمكنك توفير مساحة بحذف الصور التي أرسلتها.» (literal UTF-8, never \u escapes — run-#277
  trap).

## i18n keys (chatSheet ns + messages ns)

| key | EN | AR |
|---|---|---|
| chatSheet.deleteMessageTitle | Delete message? | حذف الرسالة؟ |
| chatSheet.deleteMessageBody | This message will be removed for both of you. If it has a photo, the photo is deleted from KoraLink storage and can't be recovered. | ستُحذف هذه الرسالة لدى الطرفين. إن كانت تحمل صورة، فستُحذف الصورة من تخزين كورا لينك ولا يمكن استعادتها. |
| chatSheet.deleteMessageConfirm | Delete | حذف |
| chatSheet.deleteMessageFailed | We couldn't delete the message. Check your connection and try again. | تعذّر حذف الرسالة. تحقق من اتصالك وحاول مجددًا. |
| messages.deletedTombstone | This message was deleted | تم حذف هذه الرسالة |
| chatSheet.dmPhotoCapReached | (REPLACED — see above) | (REPLACED — see above) |

Parity pinned: leaf counts stay equal (1426 = 1426 → +5 = 1431 = 1431). The parity walk gates the
commit.

## Item 2 — systemd StartLimit fix (files only)

`apps/player-pwa/deploy/koralink-pwa.service` + `apps/admin/deploy/koralink-admin.service`:
move `StartLimitIntervalSec=60` + `StartLimitBurst=3` from `[Service]` to `[Unit]` (BEFORE
`[Service]`), add the same PR-#406 comment line. Deploy leg: copy into
`~/.config/systemd/user/`, `systemctl --user daemon-reload` (units don't restart — the active
processes are untouched; limits arm on next start).

## Observability (AGENTS.md §4)

Pino is structured-logging by default; add `this.logger.debug/warn` on delete claims (userId,
conversationId, messageId) — no console.*. PostHog: `trackEvent('dm_message_deleted',
{ conversationId })` on success. Sentry: the mutation's captureError path covers unexpected
failures; expected 403/404 surface as authored copy, NOT Sentry noise.

## Gate 3 checklist (explicit)

- [x] Mutation returns the fully populated row (sender view included) — shape above.
- [x] Frontend type PersonalMessage accepts the exact JSON (`deletedAt` added).
- [x] Adapter: mapMessage maps `deleted_at` → `deletedAt`; WS payloads share the API shape.
- [x] No field silently undefined: API returns deleted_at/deleted_by on the tombstone row.
- [x] i18n keys exist EN+AR (table above); parity pinned by the walk + truth pins.
- [x] Uniform 404 (no existence leak); sender-only 403; ParseUuidShapePipe on both params.
- [x] Deleted rows leave EVERY list/count/last-message read (5 read paths swept).
- [x] Idempotent-send replay returns the tombstone (no re-insert).
