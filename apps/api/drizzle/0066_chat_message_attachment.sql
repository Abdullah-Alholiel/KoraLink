-- 0066_chat_message_attachment (P1-3 media leg, run #275)
--
-- Optional managed chat-photo path on match_messages:
--   /media/chat/<matchId>/<sha256>.<ext>
-- Null for text-only messages (no backfill — history keeps rendering as-is).
-- The path is validated against the managed shape by SendMessageDto +
-- MediaService; this column carries NO FK by design (the object lives in
-- SeaweedFS, not in a table; deleting a message row is a product decision
-- that the orphan-REAPER class of media.orphan-scheduler.ts may pick up
-- later — out of scope for this leg).
--
-- Idempotent per VPS convention (re-apply safe).

ALTER TABLE "match_messages" ADD COLUMN IF NOT EXISTS "attachment_path" varchar(255);
