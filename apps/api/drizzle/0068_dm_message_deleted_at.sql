-- 0068_dm_message_deleted_at (run #295, P2-514 — DM delete/recall)
-- Additive-only: two nullable columns + one partial index. No backfill by
-- design: existing messages are simply "not deleted" (NULL = live).
-- Idempotent per VPS convention (re-apply safe; 0066/0067 style).
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_by varchar(36);

-- Tombstone filter index: only deleted rows (rare) are indexed; the hot
-- paths (history scan, unread counts, last-message lateral) keep using the
-- existing conv/conv_created indexes and just AND a deleted_at IS NULL
-- predicate.
CREATE INDEX IF NOT EXISTS personal_messages_deleted_idx
  ON personal_messages (conversation_id, deleted_at)
  WHERE deleted_at IS NOT NULL;
