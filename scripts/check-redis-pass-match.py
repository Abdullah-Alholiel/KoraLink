#!/usr/bin/env python3
"""t_87370e45 (2026-12-17): compare apps/api/.env REDIS_PASSWORD with the
dedicated `koralink-staging-redis` container's actual requirepass — boolean
outputs only, no secret values printed. Supersedes the coolify-redis version:
staging owns its redis (127.0.0.1:6380); standing rule — no `coolify*`
container may ever be an app dependency or be queried by a factory run."""
import re
import subprocess
import sys

env_path = "/home/ubuntu/projects/koralink/apps/api/.env"
src = open(env_path).read()
m = re.search(r"^REDIS_PASSWORD=(.*)$", src, flags=re.M)
env_val = m.group(1) if m else None

inspect = subprocess.run(
    ["docker", "inspect", "koralink-staging-redis", "--format", "{{json .Config.Cmd}}"],
    capture_output=True, text=True, check=True,
).stdout
m2 = re.search(r"--requirepass (\S+)", inspect)
container_val = m2.group(1) if m2 else None

env_len = len(env_val) if env_val else 0
cont_len = len(container_val) if container_val else 0
has_hash = ("#" in env_val) if env_val else None
is_quoted = bool(env_val and env_val[:1] in ('"', "'"))

# Also verify the host/port env lines point at the staging container.
host_m = re.search(r"^REDIS_HOST=(.*)$", src, flags=re.M)
port_m = re.search(r"^REDIS_PORT=(.*)$", src, flags=re.M)
print(f"env REDIS_HOST: {host_m.group(1) if host_m else None}")
print(f"env REDIS_PORT: {port_m.group(1) if port_m else None}")
print(f"expected host/port: 127.0.0.1 / 6380")
print(f"env REDIS_PASSWORD present: {env_val is not None}")
print(f"env REDIS_PASSWORD length: {env_len}")
print(f"env value contains '#': {has_hash}")
print(f"env value is quoted: {is_quoted}")
print(f"container requirepass present: {container_val is not None}")
print(f"container requirepass length: {cont_len}")
print(f"VALUES MATCH: {env_val == container_val}")
sys.exit(0)
