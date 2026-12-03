-- 0062: ops broadcast verb (P1-45, run #249 — D-20261202-01) + activities
-- content column. The admin push composer (D-20261106-06: "Admin plus
-- venue-owner scoped") records ONE activities row per broadcast batch with
-- verb 'broadcast_sent'; the bell feed renders title+body from
-- activities.content (a feed row whose label says only "KoraLink sent a
-- broadcast" with no message would be useless — the run-#201 blank-row
-- lesson: a verb must carry the data its UI renders).
--
-- Enum-addition discipline (0060 precedent): ADD VALUE ... IF NOT EXISTS is
-- idempotent; the new value is NOT USED later in the same migration (PG
-- "unsafe use of new value") — the content column is a separate statement.
ALTER TYPE "ActivityVerb" ADD VALUE IF NOT EXISTS 'broadcast_sent';

-- Broadcast payload snapshot per batch: the composer's title/body, so the
-- bell row can render the announcement itself. JSONB (run #250: jsonb, not
-- json — the column is read with -> operators and may be indexed later;
-- migration NOT yet applied anywhere, PR #331 still open). No new
-- enum/table, additive-only.
ALTER TABLE "activities" ADD COLUMN "content" jsonb;
