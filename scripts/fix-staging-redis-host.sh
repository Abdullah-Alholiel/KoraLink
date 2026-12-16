#!/usr/bin/env bash
# t_00531d86: point staging REDIS_HOST at the real coolify-redis container
# (10.0.2.8 on the coolify docker network). The old value (localhost) never
# mattered — the store silently ran in-memory; under the fail-loud boot it
# would crash the API. Only the REDIS_HOST line is touched.
set -euo pipefail
cd /home/ubuntu/projects/koralink/apps/api
cp .env .env.bak-t00531d86
python3 - <<'PY'
import re
path = '.env'
src = open(path).read()
new = re.sub(r'^REDIS_HOST=.*$', 'REDIS_HOST=10.0.2.8', src, flags=re.M)
if new == src:
    raise SystemExit('REDIS_HOST line not found or unchanged')
open(path, 'w').write(new)
print('REDIS_HOST rewritten to 10.0.2.8')
PY
grep -c '^REDIS_HOST=10.0.2.8$' .env
