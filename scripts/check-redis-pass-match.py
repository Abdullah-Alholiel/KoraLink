#!/usr/bin/env python3
"""t_00531d86: compare apps/api/.env REDIS_PASSWORD with coolify-redis'
actual requirepass — boolean outputs only, no secret values printed."""
import re
import subprocess
import sys

env_path = "/home/ubuntu/projects/koralink/apps/api/.env"
src = open(env_path).read()
m = re.search(r"^REDIS_PASSWORD=(.*)$", src, flags=re.M)
env_val = m.group(1) if m else None

inspect = subprocess.run(
    ["docker", "inspect", "coolify-redis", "--format", "{{json .Config.Cmd}}"],
    capture_output=True, text=True, check=True,
).stdout
m2 = re.search(r"--requirepass (\S+)", inspect)
container_val = m2.group(1) if m2 else None

env_len = len(env_val) if env_val else 0
cont_len = len(container_val) if container_val else 0
has_hash = ("#" in env_val) if env_val else None
is_quoted = bool(env_val and env_val[:1] in ('"', "'"))
print(f"env REDIS_PASSWORD present: {env_val is not None}")
print(f"env REDIS_PASSWORD length: {env_len}")
print(f"env value contains '#': {has_hash}")
print(f"env value is quoted: {is_quoted}")
print(f"container requirepass present: {container_val is not None}")
print(f"container requirepass length: {cont_len}")
print(f"VALUES MATCH: {env_val == container_val}")
sys.exit(0)
