-- 0064: broadcast per-delivery records (P2-433 — Reviewer B #249 residual,
-- premise confirmed by the run-#252 schema census: broadcast history persisted
-- only an aggregate jsonb snapshot on the bell row; per-user outcomes were
-- discarded after send, so /broadcasts could not answer "which users failed
-- and why").
--
-- One row per (broadcast, recipient user): the authoritative delivery ledger.
-- Aggregates on the bell row (activities.content) stay as-is — they are the
-- fast history view; this table is the drill-down.
CREATE TABLE IF NOT EXISTS "public"."broadcast_deliveries" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"activity_id" varchar(36) NOT NULL,
	"user_id" varchar(36) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"detail" text,
	CONSTRAINT "broadcast_deliveries_activity_id_users_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
	CONSTRAINT "broadcast_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "broadcast_deliveries_activity_idx" ON "broadcast_deliveries" ("activity_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "broadcast_deliveries_user_idx" ON "broadcast_deliveries" ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "broadcast_deliveries_activity_user_uidx" ON "broadcast_deliveries" ("activity_id","user_id");
