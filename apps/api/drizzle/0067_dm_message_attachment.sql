-- 0067_dm_message_attachment (P2-482 DM photos, run #294)
--
-- Optional managed DM-photo path on personal_messages:
--   /media/dm/<conversationId>/<sha256>.<ext>
-- Null for text-only messages (no backfill — history keeps rendering as-is).
-- The path is validated against the managed shape by SendMessageDto +
-- MediaService; this column carries NO FK by design (the object lives in
-- SeaweedFS, not in a table). DM photos live under their OWN `dm/` prefix —
-- NEVER under `chat/`: the match-chat orphan reaper's LEG B reaps any
-- chat/<matchId>/ prefix whose MATCH row is gone, which would delete DM
-- history whenever the conversation's originating match is purged.
--
-- Idempotent per VPS convention (re-apply safe).

ALTER TABLE "personal_messages" ADD COLUMN IF NOT EXISTS "attachment_path" varchar(255);
