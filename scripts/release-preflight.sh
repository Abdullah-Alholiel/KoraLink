#!/usr/bin/env bash
# release-preflight.sh — fail fast when a production-required setting is
# missing BEFORE the promote spends anyone's time (Life-OS worker request
# D-20261203-02, run #251).
#
# Why: since PR #335 the API FAILS AT BOOT in a prod-like runtime without a
# real redis store (apps/api/src/common/security/cache-store.ts
# assertCacheStore — "Fix REDIS_*/CACHE_STORE so the redis store loads, or run
# a non-prod NODE_ENV"). A promote that ships without REDIS_HOST/PORT/PASSWORD
# on the production API app would boot-refuse every Coolify deploy of the
# release. This script checks NAMES ONLY — it never prints values (secrets
# never reach stdout, logs, or CI output).
#
# Usage:
#   scripts/release-preflight.sh --env-file /path/to/prod.env [NAME ...]
#   scripts/release-preflight.sh NAME ...            # checks current process env
#   scripts/release-preflight.sh --env-file f.env --allow-empty NAME NAME ...
#
# With no NAMEs, DEFAULT_REQUIRED is checked. Exit codes:
#   0 = all required names present and non-empty
#   1 = at least one required name is ABSENT or EMPTY
#   2 = usage error (no env source resolvable / bad flag)
#
# Row states printed per name (value NEVER printed):
#   SET      present, non-empty
#   EMPTY    present but empty (fails unless --allow-empty)
#   ABSENT   not defined at all
set -uo pipefail

ENV_FILE=""
ALLOW_EMPTY_LIST=""

# PR #335 (cache-store fail-loud): a prod-like boot with a non-redis store is
# a boot refusal — the three REDIS_* names are the standing prod requirement.
# DATABASE_URL is the boot-critical DB handle (getOrThrow in the config load).
DEFAULT_REQUIRED=(
  REDIS_HOST
  REDIS_PORT
  REDIS_PASSWORD
  DATABASE_URL
)

usage() {
  echo "usage: release-preflight.sh [--env-file FILE] [--allow-empty NAME]... [NAME ...]" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file)
      [ $# -ge 2 ] || usage
      ENV_FILE="$2"; shift 2 ;;
    --allow-empty)
      [ $# -ge 2 ] || usage
      ALLOW_EMPTY_LIST="$ALLOW_EMPTY_LIST $2"; shift 2 ;;
    --help|-h)
      sed -n '2,30p' "$0"; exit 0 ;;
    -*)
      usage ;;
    *)
      break ;;
  esac
done

if [ -n "$ENV_FILE" ] && [ ! -f "$ENV_FILE" ]; then
  echo "release-preflight: env file not found: $ENV_FILE" >&2
  exit 2
fi

# Exact-name lookup: literal prefix match "NAME=" (no regex metachar risk — a
# caller-supplied NAME containing '.' or '+' must never match another var's
# line). Uses awk string indexing instead of grep -E. Prints the RAW value
# (may be empty); exit 1 when the name is absent. Last assignment wins
# (dotenv behavior) — tail -1 after the awk pass.
env_lookup() { # $1=FILE $2=NAME
  awk -v key="$2=" '
    # tolerate an optional "export " prefix and leading whitespace (operator
    # hand-written env files — r2 minor); the VALUE still starts after the
    # first "=" and is never evaluated.
    {
      line=$0
      sub(/^[[:space:]]*export[[:space:]]+/, "", line)
      sub(/^[[:space:]]+/, "", line)
      if (index(line, key) == 1) { sub(/^[^=]*=/, "", line); val=line; found=1 }
    }
    END { if (found) print val; else exit 1 }
  ' "$1" | tail -1
}

# Read one NAME's raw value: from --env-file (last assignment wins, matching
# dotenv behavior) or from the current process environment. Robust against
# values containing '&' or quotes (the prod-URI '&' trap): the value is never
# evaluated, never printed.
# Sets the GLOBALS V_VAL (raw value) + V_STATE (SET | EMPTY | ABSENT).
# NOTE: must be called directly, NOT in a $(...) substitution — a subshell
# cannot set the caller's globals (set -u would then see V_STATE unbound).
read_setting() { # $1=NAME
  local name="$1" line=""
  V_STATE="ABSENT"
  V_VAL=""
  if [ -n "$ENV_FILE" ]; then
    if line="$(env_lookup "$ENV_FILE" "$name")"; then
      V_STATE="EMPTY"
    else
      line=""
    fi
  else
    if line="$(printenv "$name" 2>/dev/null)"; then
      V_STATE="EMPTY"
    else
      line=""
    fi
  fi
  # strip one layer of surrounding quotes + trailing CR/whitespace
  line="${line%$'\r'}"
  line="$(printf '%s' "$line" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//')"
  if [ -n "$line" ]; then
    V_STATE="SET"
    V_VAL="$line"
  fi
}

is_allow_empty() { # $1=NAME
  printf '%s' " $ALLOW_EMPTY_LIST " | grep -q " $1 "
}

if [ $# -gt 0 ]; then
  REQUIRED=("$@")
else
  REQUIRED=("${DEFAULT_REQUIRED[@]}")
fi

echo "== release preflight — $(date -u '+%Y-%m-%d %H:%MZ') =="
if [ -n "$ENV_FILE" ]; then
  echo "source: $ENV_FILE (names only — values never printed)"
else
  echo "source: current process environment (names only — values never printed)"
fi

FAIL=0
for name in "${REQUIRED[@]}"; do
  read_setting "$name"
  if [ "$V_STATE" != "SET" ]; then
    # --allow-empty excuses EMPTY only — an ABSENT name is still a FAIL even
    # when allowed-empty (the flag promises "may be empty", not "may be
    # undefined" — r2 minor).
    if [ "$V_STATE" = "EMPTY" ] && is_allow_empty "$name"; then
      echo "  [ok]      $name=$V_STATE (allowed empty)"
    else
      echo "  [MISSING] $name=$V_STATE"
      FAIL=1
    fi
  else
    echo "  [ok]      $name=SET"
  fi
done

if [ "$FAIL" -eq 1 ]; then
  echo "release-preflight: FAIL — a production-required setting is missing."
  echo "  Prod-like boots refuse to start without a real redis store (PR #335"
  echo "  assertCacheStore) and a reachable database. Fix the env, then re-run."
  exit 1
fi

# The OTHER path to the PR #335 boot refusal: an explicit CACHE_STORE=memory
# in a prod-like env FAILS AT BOOT no matter what the REDIS_* values say
# (resolveCacheStore honors the explicit value; assertCacheStore then throws).
# Same quote/CR stripping as read_setting (r3 minor: a quoted CACHE_STORE=
# "memory" or a CRLF file must not slip past this gate).
cs=""
if [ -n "$ENV_FILE" ]; then
  if line="$(env_lookup "$ENV_FILE" CACHE_STORE 2>/dev/null)"; then
    line="${line%$'\r'}"
    cs="$(printf '%s' "$line" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//')"
  fi
else
  cs="$(printenv CACHE_STORE 2>/dev/null || true)"
  cs="${cs%$'\r'}"
  cs="$(printf '%s' "$cs" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//')"
fi
if [ "$cs" = "memory" ]; then
  echo "release-preflight: FAIL — CACHE_STORE=memory is a prod-like BOOT REFUSAL"
  echo "  (PR #335 assertCacheStore: OTP codes/cooldowns would be process-local)."
  echo "  Unset it (prod-like defaults to redis) or set CACHE_STORE=redis."
  exit 1
fi

echo "release-preflight: PASS — all required settings present."
exit 0
