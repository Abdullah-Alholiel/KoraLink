/**
 * E2E probe: chat photo attachments on LIVE staging (run #275, PR #381).
 * Dev-login → upload PNG → send photo-only message → history → auth-gated
 * serve → negative paths (foreign path 400, other-match 400, unauth 401).
 * Cleanup: probe message row deleted; probe object content-addressed
 * (cap-bounded, left in place). Never prints secrets or phones.
 */
const BASE = 'http://127.0.0.1:3001/api/v1';
const PHONE = '+966500000001'; // seed player (dev-login enabled on staging)

const pg = (await import('postgres')).default(process.env.DATABASE_URL, {
  max: 1,
  prepare: false,
});

async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}
function assert(cond, label) {
  console.log(cond ? `PASS ${label}` : `FAIL ${label}`);
  if (!cond) process.exitCode = 1;
}

// 0. SEED — throwaway fixture rows (e2e- ids, deterministic reset). The seed
// player exists but has no chat-open match on staging, so the probe mints a
// venue (owner = the player — venues.owner_id is an FK to users, so no fake
// user rows), pitch, match (host = the player) and roster row, runs the
// whole chain, and deletes them.
await pg`INSERT INTO venues (id, owner_id, name, city, address, location, is_approved)
  SELECT 'e2e-chatmedia-venue', id, 'ChatMedia E2E Venue', 'Riyadh', 'E2E probe address',
          ST_GeographyFromText('POINT(46.6753 24.7136)'), true
  FROM users WHERE phone = '+966500000001'
  ON CONFLICT (id) DO NOTHING`;
await pg`INSERT INTO pitches (id, venue_id, name, size, surface_type, environment, hourly_rate)
  VALUES ('e2e-chatmedia-pitch', 'e2e-chatmedia-venue', 'ChatMedia E2E Pitch 7v7',
          '7v7', 'Grass', 'Indoor', 0.00)
  ON CONFLICT (id) DO UPDATE SET size = EXCLUDED.size`;
await pg`INSERT INTO matches (id, host_id, pitch_id, title, match_type, gender_rule,
         status, scheduled_at, duration_mins, price_per_player,
         pitch_cost_sar, max_players, min_players, location, booking_mode)
  SELECT 'e2ee0000-0000-4000-8000-00000000e2e1', u.id, 'e2e-chatmedia-pitch',
         'ChatMedia E2E Match', 'Casual', 'Mixed',
         'Open', now() + interval '26 hours', 90, 0.00, 0.00,
         14, 12,
         ST_GeographyFromText('POINT(46.6753 24.7136)'), 'koralink'
  FROM users u
  CROSS JOIN pitches p WHERE p.id = 'e2e-chatmedia-pitch' AND u.phone = '+966500000001'
  ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
    scheduled_at = EXCLUDED.scheduled_at`;
await pg`INSERT INTO match_players (id, match_id, user_id, team, is_host)
  VALUES (gen_random_uuid(), 'e2ee0000-0000-4000-8000-00000000e2e1', (SELECT id FROM users WHERE phone = '+966500000001'), 'Home', true)
  ON CONFLICT (match_id, user_id) DO NOTHING`;
console.log('PASS fixture seeded (e2e-chatmedia-*)');

// 1. Find the player's user id + the seeded chat-open match.
const users = await pg`SELECT id FROM users WHERE phone = ${PHONE}`;
assert(users.length === 1, 'seed player exists');
const userId = users[0].id;

const rows = await pg`
  SELECT mp.match_id AS id FROM match_players mp
  JOIN matches m ON m.id = mp.match_id
  WHERE mp.user_id = ${userId}
    AND m.status IN ('Open','Full')
    AND m.scheduled_at + (m.duration_mins || ' minutes')::interval > NOW()
  LIMIT 1`;
assert(rows.length === 1, 'chat-open member match found');
const matchId = rows[0].id;

const other = await pg`
  SELECT id FROM matches WHERE id <> ${matchId} LIMIT 1`;
const otherMatchId = other[0].id;

// 2. Dev-login → cookie
const login = await fetch(`${BASE}/auth/dev-login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone: PHONE, surface: 'player' }),
});
assert(login.status === 200 || login.status === 201, `dev-login ${login.status}`);
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
assert(cookie.startsWith('access_token='), 'auth cookie obtained');
const auth = { Cookie: cookie };

// 3. Upload a tiny VALID PNG (magic bytes; ≥12 bytes for the sniffer)
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48,
  0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
]);
const form = new FormData();
form.append('file', new Blob([png], { type: 'image/png' }), 'probe.png');
const up = await fetch(`${BASE}/media/chat?matchId=${matchId}`, {
  method: 'POST',
  headers: auth,
  body: form,
});
const upBody = await jsonOf(up);
if (up.status !== 201) console.log('upload body:', JSON.stringify(upBody));
assert(up.status === 201, `upload 201 (got ${up.status})`);
assert(
  typeof upBody?.path === 'string' &&
    upBody.path === upBody.path.toLowerCase() &&
    /^\/media\/chat\/[0-9a-f-]{36}\/[0-9a-f]{64}\.png$/.test(upBody.path),
  'upload returns managed lowercase path',
);
const attachmentPath = upBody.path;

// 4. Send a PHOTO-ONLY message (empty content) via REST
const cmid = `probe-${Date.now()}`;
const send = await fetch(`${BASE}/matches/${matchId}/messages`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ content: '', clientMessageId: cmid, attachmentPath }),
});
assert(send.status === 201, `photo-only send 201 (got ${send.status})`);
const sentMsg = await send.json();
assert(sentMsg?.attachment_path === attachmentPath, 'send echoes attachment_path');
assert(sentMsg?.client_message_id === cmid, 'send echoes client_message_id');

// 5. Idempotent retry: same cmid → same row id
const retry = await fetch(`${BASE}/matches/${matchId}/messages`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ content: '', clientMessageId: cmid, attachmentPath }),
});
const retryMsg = await retry.json();
assert(retryMsg?.id === sentMsg.id, 'idempotent photo retry reconciles to same row');

// 6. History carries the attachment
const hist = await fetch(`${BASE}/matches/${matchId}/messages?limit=100`, {
  method: 'GET',
  headers: auth,
});
const histArr = await hist.json();
const found = Array.isArray(histArr) ? histArr.find((m) => m.id === sentMsg.id) : null;
assert(!!found && found.attachment_path === attachmentPath, 'history carries attachment_path');

// 7. Auth-gated serve: member → 200 image/png byte-identical
const serve = await fetch(`${BASE}${attachmentPath}`, { method: 'GET', headers: auth });
const served = Buffer.from(await serve.arrayBuffer());
assert(serve.status === 200, `serve 200 (got ${serve.status})`);
assert(
  (serve.headers.get('content-type') ?? '').includes('image/png'),
  'serve content-type image/png',
);
assert(served.equals(png), 'serve bytes byte-identical round-trip');
assert(
  (serve.headers.get('cache-control') ?? '').includes('private'),
  'serve cache private (members-only)',
);

// 8. Unauthenticated serve → 401
const anon = await fetch(`${BASE}${attachmentPath}`, { method: 'GET' });
assert(anon.status === 401, `unauth serve 401 (got ${anon.status})`);

// 9. Foreign-surface path → 400
const bad1 = await fetch(`${BASE}/matches/${matchId}/messages`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    content: 'x',
    clientMessageId: `${cmid}-b1`,
    attachmentPath: `/media/venues/x/${'a'.repeat(64)}.jpg`,
  }),
});
assert(bad1.status === 400, `venue path rejected 400 (got ${bad1.status})`);

// 10. Other-match path → 400 (PR-Agent r1 guard, live)
const bad2 = await fetch(`${BASE}/matches/${matchId}/messages`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    content: 'x',
    clientMessageId: `${cmid}-b2`,
    attachmentPath: `/media/chat/${otherMatchId}/${'a'.repeat(64)}.jpg`,
  }),
});
assert(bad2.status === 400, `other-match path rejected 400 (got ${bad2.status})`);

// 11. Both-empty → 400
const bad3 = await fetch(`${BASE}/matches/${matchId}/messages`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ content: '', clientMessageId: `${cmid}-b3` }),
});
assert(bad3.status === 400, `both-empty rejected 400 (got ${bad3.status})`);

// 12. Cleanup: delete the probe message row, then the fixture rows
// (must run in FK order; the object stays — content-addressed, cap-bounded).
await pg`DELETE FROM match_messages WHERE client_message_id = ${cmid}`;
const gone = await pg`SELECT id FROM match_messages WHERE client_message_id = ${cmid}`;
assert(gone.length === 0, 'probe message row deleted');
await pg`DELETE FROM match_players WHERE match_id = 'e2ee0000-0000-4000-8000-00000000e2e1'`;
await pg`DELETE FROM matches WHERE id = 'e2ee0000-0000-4000-8000-00000000e2e1'`;
await pg`DELETE FROM pitches WHERE id = 'e2e-chatmedia-pitch'`;
await pg`DELETE FROM venues WHERE id = 'e2e-chatmedia-venue'`;
const leftover = await pg`SELECT id FROM matches WHERE id = 'e2ee0000-0000-4000-8000-00000000e2e1'`;
assert(leftover.length === 0, 'fixture rows deleted (venue→pitch→match→roster)');

await pg.end();
console.log('E2E probe complete.');
