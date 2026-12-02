#!/usr/bin/env bash
# t_00531d86 post-deploy acceptance probe (run AFTER deploy-staging.sh).
# Channel: EMAIL OTP (POST /auth/email/*) — staging has no Unifonic SID (the
# SMS send-otp 503s by the 2026-11-16 P0 fail-closed gate), and the email
# flow shares the SAME OtpStoreService / CACHE_MANAGER / redis store, so the
# persistence proof transfers. OTP key: otp:email:<email>.
# 1. boot log shows the redis-backed store line (and the old in-memory lie is gone)
# 2. send-otp → code read from REDIS (never from process memory)
# 3. fresh marker → restart koralink-api → marker + code both survive
# 4. verify-otp with the PRE-restart code still succeeds (THE acceptance proof)
# 5. cooldown counter survived (second send within 60s must 429)
set -uo pipefail
API="http://127.0.0.1:3001/api/v1"
EMAIL="factory-admin@example.com"   # staging admin fixture (reserved address)
TOK="XXXX.DUMMY.TOKEN.XXXX"         # staging runs the Cloudflare TEST secret (always-pass)

say() { echo "==> $*"; }
fail() { echo "[FAIL] $*"; exit 1; }

# redis_get <key> — prints the value or MISSING (credentials from app .env).
redis_get() {
  (cd /home/ubuntu/projects/koralink/apps/api && node --env-file=.env -e '
import("redis").then(async ({ createClient }) => {
  const pw = process.env.REDIS_PASSWORD || "";
  const c = createClient({ socket: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT||6379) }, password: pw || undefined });
  await c.connect();
  console.log((await c.get(process.argv[1])) ?? "MISSING");
  await c.quit();
});' "$1" 2>&1)
}

say "1. boot log line"
journalctl --user -u koralink-api --since "-10 min" 2>/dev/null | grep -F "OTP store backed by" | tail -1 | tee /tmp/t00531d86-bootline.txt
grep -q "OTP store backed by 'redis' cache store." /tmp/t00531d86-bootline.txt || fail "boot log does not show redis-backed store"
journalctl --user -u koralink-api --since "-10 min" 2>/dev/null | grep -qF "backed by in-memory cache-manager" && fail "old in-memory lie still logging" || echo "    [ok] old in-memory line gone"

say "2. email send-otp"
SEND="$(curl -s -o /tmp/t00531d86-send.json -w '%{http_code}' -X POST "$API/auth/email/send-otp" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"turnstileToken\":\"$TOK\"}")"
echo "    send-otp: $SEND $(cat /tmp/t00531d86-send.json)"
[ "$SEND" = "202" ] || [ "$SEND" = "200" ] || fail "email send-otp failed ($SEND)"
sleep 1
CODE="$(redis_get "otp:email:$EMAIL")"
CODE="${CODE//\"/}"   # redis-yet stores JSON — a raw client read returns "546572" with quotes
[[ "$CODE" =~ ^[0-9]{6}$ ]] || fail "no OTP code in redis under otp:email:$EMAIL (got: $CODE)"
echo "    code retrieved from redis: length ${#CODE}"

say "3. fresh marker → restart → survive"
(cd /home/ubuntu/projects/koralink/apps/api && node --env-file=.env -e '
import("redis").then(async ({ createClient }) => {
  const pw = process.env.REDIS_PASSWORD || "";
  const c = createClient({ socket: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT||6379) }, password: pw || undefined });
  await c.connect();
  await c.set("otp:preflight:fresh-marker", new Date().toISOString(), { PX: 600000 });
  await c.quit();
  console.log("WRITTEN");
});' > /tmp/t00531d86-marker.log 2>&1) || fail "fresh marker write failed: $(cat /tmp/t00531d86-marker.log)"
grep -q WRITTEN /tmp/t00531d86-marker.log || fail "marker write did not confirm"
echo "    restarting koralink-api..."
systemctl --user restart koralink-api.service
H="000"
for i in $(seq 1 30); do
  H="$(curl -s -o /dev/null -w '%{http_code}' "$API/health" 2>/dev/null || echo 000)"
  [ "$H" = "200" ] && break
  sleep 1
done
[ "$H" = "200" ] || fail "API did not come back after restart"
echo "    [ok] API healthy post-restart"

MARKER_READ="$(redis_get "otp:preflight:fresh-marker")"
echo "    marker value: $MARKER_READ"
[ "$MARKER_READ" != "MISSING" ] && [ -n "$MARKER_READ" ] || fail "fresh marker did not survive the restart"
echo "    [ok] marker survived the restart"

say "4. verify-otp with the PRE-restart code"
VERIFY="$(curl -s -o /tmp/t00531d86-verify.json -w '%{http_code}' -X POST "$API/auth/email/verify-otp" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"code\":\"$CODE\",\"surface\":\"ops\",\"responseToken\":true}")"
echo "    verify-otp: $VERIFY $(head -c 120 /tmp/t00531d86-verify.json)"
[ "$VERIFY" = "200" ] || fail "verify-otp FAILED after restart — codes did not persist"
echo "    [ok] code survived the restart and verified"

say "5. cooldown survived (immediate second send must 429)"
SEND2="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/auth/email/send-otp" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"turnstileToken\":\"$TOK\"}")"
echo "    second send-otp: $SEND2"
[ "$SEND2" = "429" ] || fail "cooldown did not persist across restart (got $SEND2, want 429)"
echo "    [ok] cooldown counter persisted"

echo ""
echo "ALL PROBES PASS — OTP store is genuinely redis-backed and restart-persistent."
