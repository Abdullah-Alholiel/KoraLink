#!/usr/bin/env bash
# t_00531d86: sync REDIS_PASSWORD in apps/api/.env from coolify-redis' real
# requirepass (read live from the container's Cmd). Values never printed.
set -euo pipefail
cd /home/ubuntu/projects/koralink/apps/api
cp .env .env.bak-t00531d86-pass
python3 - <<'PY'
import json, re, subprocess

inspect = subprocess.run(
    ["docker", "inspect", "coolify-redis", "--format", "{{json .Config.Cmd}}"],
    capture_output=True, text=True, check=True,
).stdout
cmd = json.loads(inspect)
pw = cmd[cmd.index("--requirepass") + 1] if "--requirepass" in cmd else None
if not pw:
    raise SystemExit("container has no requirepass — refusing to write")

path = ".env"
src = open(path).read()
if re.search(r"^REDIS_PASSWORD=.*$", src, flags=re.M):
    new = re.sub(r"^REDIS_PASSWORD=.*$", "REDIS_PASSWORD=" + pw, src, flags=re.M)
else:
    new = re.sub(r"^REDIS_PORT=.*$", lambda m: m.group(0) + "\nREDIS_PASSWORD=" + pw, src, count=1, flags=re.M)
open(path, "w").write(new)

check = re.search(r"^REDIS_PASSWORD=(.*)$", open(path).read(), flags=re.M)
print("REDIS_PASSWORD now set:", bool(check and check.group(1)))
print("length:", len(check.group(1)) if check else 0)
print("matches container:", check.group(1) == pw if check else False)
PY
