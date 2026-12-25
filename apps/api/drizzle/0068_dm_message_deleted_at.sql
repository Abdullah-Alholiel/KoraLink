-- 0068_dm_message_deleted_at (run #295, P2-514 — DM delete/recall)
-- Additive-only: two nullable columns. No backfill by design: existing
-- messages are simply "not deleted" (NULL = live).
-- Idempotent per VPS convention (re-apply safe; 0066/0067 style).
-- NO tombstone index (PR-Agent r1 on PR #422, dead-index finding): every
-- read path filters deleted_at IS NULL (the LIVE side), which a partial
-- index on the deleted side can never serve — deleted rows are rare, so
-- the existing personal_messages_conv_idx already covers the scans; if
-- deleted-row volume ever justifies it, add a FULL (conversation_id,
-- deleted_at) index then, measured.
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE personal_messages ADD COLUMN IF NOT EXISTS deleted_by varchar(36);
