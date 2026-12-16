/**
 * Apply migration 0066 (chat attachment_path) to the STAGING database.
 * VPS hand-written-migration recipe: apply SQL → journal row → post-state
 * verify. One-shot: `node --env-file=.env scripts/kl-apply-0066.mjs`
 * (run from apps/api/ so .env resolves). Never prints connection strings.
 */
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });

try {
  // 1. Pre-state
  const preCol = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'match_messages' AND column_name = 'attachment_path'`;
  console.log('pre-state column present:', preCol.length > 0);

  // 2. Apply (idempotent)
  if (preCol.length === 0) {
    await sql`ALTER TABLE "match_messages" ADD COLUMN "attachment_path" varchar(255)`;
    console.log('applied: ALTER TABLE match_messages ADD COLUMN attachment_path varchar(255)');
  } else {
    console.log('column already exists — skipping DDL (idempotent)');
  }

  // 3. Journal row
  const j = await sql`
    INSERT INTO public.__drizzle_migrations (hash, created_at)
    SELECT '0066_chat_message_attachment', NOW()
    WHERE NOT EXISTS (
      SELECT 1 FROM public.__drizzle_migrations WHERE hash = '0066_chat_message_attachment'
    )
    RETURNING hash`;
  console.log('journal row:', j.length > 0 ? 'inserted' : 'already present');

  // 4. Post-state verify
  const post = await sql`
    SELECT column_name, data_type, character_maximum_length
    FROM information_schema.columns
    WHERE table_name = 'match_messages' AND column_name = 'attachment_path'`;
  console.log('post-state:', JSON.stringify(post[0]));
  const tail = await sql`
    SELECT hash FROM public.__drizzle_migrations ORDER BY created_at DESC LIMIT 3`;
  console.log('journal tail:', tail.map((r) => r.hash).join(', '));
} finally {
  await sql.end();
}
