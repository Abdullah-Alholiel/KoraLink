-- 0063: signup consent record (D-20261206-01, run #257 — Life OS worker
-- request; PDPL: the login page shows a terms/privacy accept line, but the
-- app never recorded WHICH version a user accepted or WHEN).
--
-- Two additive nullable columns on users (account-level consent — the login
-- form is shared by phone and email signup; there is no separate players
-- table). NULL = consent not yet recorded (every existing user — backfill is
-- deliberately NOT fabricated: a backfilled consent row would be a false
-- legal record; the columns populate on each user's next login).
ALTER TABLE "users" ADD COLUMN "terms_accepted_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN "terms_version" varchar(20);
