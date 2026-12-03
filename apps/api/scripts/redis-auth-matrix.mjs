// t_00531d86: isolate the redis auth failure — three connection forms, boolean
// outcomes only. The password is read from .env and NEVER printed.
import { createClient } from 'redis';
import { readFileSync } from 'node:fs';

const envSrc = readFileSync('.env', 'utf8');
const get = (k) => envSrc.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '';
const host = get('REDIS_HOST') || 'localhost';
const port = Number(get('REDIS_PORT') || '6379');
const pw = get('REDIS_PASSWORD');
console.log(`target ${host}:${port}, pw length ${pw.length}`);

async function tryForm(label, opts) {
  const c = createClient(opts);
  try {
    await c.connect();
    const pong = await c.ping();
    console.log(`${label}: OK (${pong})`);
    await c.quit();
    return true;
  } catch (e) {
    console.log(`${label}: FAIL (${String(e.message).slice(0, 80)})`);
    try { c.destroy(); } catch { /* already gone */ }
    return false;
  }
}

// (a) URL form with encodeURIComponent (what app.module.ts does today)
const enc = encodeURIComponent(pw);
await tryForm('a) url+encodeURIComponent', {
  url: `redis://${enc}@${host}:${port}`,
  socket: { connectTimeout: 5000 },
});

// (b) URL form with the raw password
await tryForm('b) url+raw', {
  url: `redis://${pw}@${host}:${port}`,
  socket: { connectTimeout: 5000 },
});

// (c) discrete socket + password fields (no URL parsing at all)
await tryForm('c) socket+password', {
  socket: { host, port, connectTimeout: 5000 },
  password: pw,
});
