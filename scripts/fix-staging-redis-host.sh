#!/usr/bin/env bash
# t_87370e45 (2026-12-17): point staging REDIS_HOST/REDIS_PORT at the dedicated
# `koralink-staging-redis` container (redis:7-alpine, host-loopback bind
# 127.0.0.1:6380). Staging must never depend on Coolify's platform redis —
# standing rule: no `coolify*` container
# may ever be an app dependency or be queried by a factory run. Only the
# REDIS_HOST and REDIS_PORT lines are touched; the password is unchanged.
set -euo pipefail
cd /home/ubuntu/projects/koralink/apps/api
cp .env .env.bak-staging-redis-host
python3 - <<'PY'
import re
path = '.env'
src = open(path).read()
new = re.sub(r'^REDIS_HOST=.*$', 'REDIS_HOST=127.0.0.1', src, flags=re.M)
if new == src:
    raise SystemExit('REDIS_HOST line not found or unchanged')
new = re.sub(r'^REDIS_PORT=.*$', 'REDIS_PORT=6380', new, flags=re.M)
open(path, 'w').write(new)
print('REDIS_HOST rewritten to 127.0.0.1, REDIS_PORT to 6380')
PY
grep -c '^REDIS_HOST=127.0.0.1$' .env
grep -c '^REDIS_PORT=6380$' .env
echo "next: restart koralink-api and check the boot log for \"OTP store backed by 'redis' cache store.\""
