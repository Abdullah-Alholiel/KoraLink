# Restore Drill — Nightly Prod Dump (runbook)

**Status:** PROVEN 2026-11-15 (factory run #209). Close-line evidence for D-20261113-09 /
launch condition 5. Repeat quarterly or after any schema/migration change.
**Extended run #270 (2026-12-13):** offsite restore path added (§Offsite, below) —
the sharded GitHub-backup-repo format that P2-452 (PR #373) introduced; proven on
that format by rehearsal `~/projects/life-os/readiness/rehearsal-20261212/`
(restore-sharded.log: 30/30 tables identical, real remote part + manifest
re-pulled and 10/10 objects sha-verified).

## What this proves
The nightly prod dump (`koralink-prod-YYYYMMDD-HHMMSS.sql.gz`,
`koralink-backup-prod.timer` 03:20 UTC → `/home/ubuntu/backups/koralink-prod/`)
restores cleanly into a throwaway Postgres container with the **full Drizzle
journal** (row count = `python3 -c "import json;print(len(json.load(open('apps/api/drizzle/meta/_journal.json'))['entries']))"`
from the repo — was 60 on 2026-11-15, 62 from 0059/0060), all 30+ tables, and
PostGIS live. Restoring prod is possible; the procedure below is the tested path.

## Preconditions
- Docker on the VPS (rootless agent user can run containers).
- The dump's source is **production Postgres — Coolify `koralink-prod-pg` on the
  VPS (since the 2026-11-16 cutover; Neon is NOT production)** running PG 17.x —
  the restore container must be **PG major 17** and have the **PostGIS extension
  available** (schema has `geography` columns + `CREATE EXTENSION postgis`).
- The dump was produced by psql/pg_restore 17.6 (inside `momentum-db`). Its plain
  SQL contains psql 17.6 meta-commands (`\restrict`) that **older psql clients
  choke on** — restore with a 17.6 client.

## Image selection (ARM64 VPS — hard-won)
| Image | Verdict |
|---|---|
| `postgres:17-alpine` | ❌ no PostGIS extension available |
| `postgis/postgis:17-3.5-alpine` | ❌ no arm64 manifest |
| `postgis/postgis:17-3.5` (amd64 under `--platform`) | ✅ works under emulation; boots in ~35 s |
| `supabase/postgres:17.6.1.136` | ❌ crashes at boot (hardcoded `supabase_admin` init) |

## Procedure (copy-paste)
```bash
# 1. Latest dump
DUMP=$(ls -t /home/ubuntu/backups/koralink-prod/koralink-prod-*.sql.gz | head -1)

# 2. Throwaway container (NEVER restore into prod/staging)
docker run -d --platform linux/amd64 --name koralink-restore-drill \
  -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=drill postgis/postgis:17-3.5
sleep 35 && docker exec koralink-restore-drill pg_isready -U postgres

# 3. Network join: the only arm64 psql 17.6 client lives in momentum-db
docker network connect momentum-supabase_default koralink-restore-drill

# 4. Restore via the momentum-db client (17.6 — handles \restrict)
#    pipefail: a mid-stream zcat failure must NOT be masked by psql exiting 0
set -o pipefail
zcat "$DUMP" | docker exec -i -e PGPASSWORD=drill momentum-db bash -c \
  "psql -h koralink-restore-drill -U postgres -d drill -v ON_ERROR_STOP=1 -q"
```

## Acceptance checks (all must pass)
```bash
docker exec -e PGPASSWORD=drill momentum-db psql -h koralink-restore-drill \
  -U postgres -d drill -At -c "
SELECT 'journal: '||(SELECT COUNT(*) FROM drizzle.__drizzle_migrations);  -- must equal the repo journal count (see above); 62 as of 0060
SELECT 'tables: '||(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public');
SELECT 'users: '||(SELECT COUNT(*) FROM users);
SELECT 'postgis: '||(SELECT PostGIS_Full_Version() LIKE '%POSTGIS%');"
```
2026-11-15 (dump `koralink-prod-20261115-032025.sql.gz`, 11.9 KB gzipped,
dumped from prod PG 17.12): journal **60/60**, 32 public tables, users **2**,
activity/settlement/dispute tables present at 0 rows (prod is seed-state
pre-launch), PostGIS OK. Restore elapsed: **2 s**; wall incl. container boot
~15 min (dominated by image pull).

## Teardown
```bash
docker rm -f koralink-restore-drill
rm -f /tmp/restore-drill.sql
```

## Notes
- `ON_ERROR_STOP=1` makes any restore error fatal — RC≠0 means NO silent partial
  restore; treat as failed drill.
- Prod DB mutations are owner-gated (DECISIONS.md 2026-11-03); this drill only
  ever touches a throwaway container.
- If journal count ≠ repo journal entry count, a migration drifted — stop and
  reconcile before trusting the restore (compare against
  `apps/api/drizzle/meta/_journal.json`).

## Offsite restore — the sharded GitHub backup repo (P2-452 format)

Nightly pushes land in the PRIVATE GitHub backup repo (`GH_BACKUP_REPO` in
`/home/ubuntu/.config/koralink/offsite.env`, owner-authorized) as
**age-encrypted, split parts**: `uploads/2026/12/<name>.age.part-000-of-NNN`
(zero-padded = plain glob order). Two artifact families:

| Artifact | Repo path | Contains |
|---|---|---|
| Prod DB dump | `<YYYY>/<MM>/koralink-prod-<stamp>.sql.gz.age.part-*` | gzip SQL |
| Uploads archive | `uploads/<YYYY>/<MM>/koralink-uploads-<stamp>.tar.gz.age.part-*` | tar.gz of both SeaweedFS buckets |
| Uploads manifest | `uploads/<YYYY>/<MM>/koralink-uploads-<stamp>.manifest.json.age` | per-object bucket/key/size/sha256 |

Keys live on this VPS only: `/home/ubuntu/.config/koralink/koralink-offsite.key`
(age private, 0600) + `.pub`. The repo alone is USELESS without the key file —
back it up separately (print or offline copy) or the offsite copy is unwinding
a one-way door.

### Reassemble → decrypt → restore (DB dump)
```bash
export GH_CONFIG_DIR=/home/ubuntu/.hermes/profiles/fullstack-dev/home/.config/gh
source /home/ubuntu/.config/koralink/offsite.env   # GH_BACKUP_REPO

# 1. pull the newest dump's parts (raw accept header — Contents JSON .content is empty >1MB)
NEWEST=$(gh api "repos/$GH_BACKUP_REPO/contents/2026/12" --jq '.[].name' | grep '^koralink-prod-.*part-000-of-' | sort | tail -1)
BASE=${NEWEST%%.age.part-*}
mkdir -p /tmp/offsite-restore && cd /tmp/offsite-restore
for SUF in $(gh api "repos/$GH_BACKUP_REPO/contents/2026/12" --jq '.[].name' | grep "^$BASE.age.part-" | sed 's/.*part-//;s/-of-.*//'); do
  gh api "repos/$GH_BACKUP_REPO/contents/2026/12/$BASE.age.part-$SUF" -H "Accept: application/vnd.github.raw" > "$BASE.age.part-$SUF"
done

# 2. reassemble (zero-padded = glob order) → decrypt → verify gzip magic
cat "$BASE".age.part-* | /home/ubuntu/.local/bin/age -d -i /home/ubuntu/.config/koralink/koralink-offsite.key > dump.sql.gz
file dump.sql.gz   # must say gzip

# 3. restore into a THROWAWAY container (PG17 + PostGIS — see image table above);
#    exactly the §Procedure steps with dump.sql.gz in place of the zcat stage
```

### Reassemble → decrypt → verify (uploads archive + manifest)
```bash
# same pull loop under uploads/2026/12/ for <stamp>.tar.gz.age.part-* and
# <stamp>.manifest.json.age, then:
cat <stamp>.tar.gz.age.part-* | age -d -i <key> > uploads.tar.gz
age -d -i <key> < <stamp>.manifest.json.age > manifest.json
# per-object sha256 audit against manifest.json (see
# ~/projects/life-os/readiness/rehearsal-20261212/ for the exact loop)
```

### PG16 canary scoping note
The nightly canary restores on the staging PG16 container with a
`SET transaction_timeout` line-scope (PG16-only limitation, mirrored at
`scripts/db-offsite-push.sh:191-201`); **PG17 — the actual v4 prod restore
target — restores clean with ZERO edits** (proven on the Coolify prod PG17.6
container, throwaway DB, rehearsal 2026-12-12).

### Drill log (offsite lane)
- **2026-12-12 (factory run #269, D-20261212-02):** sharded round-trip
  byte-identical at every stage; 30/30 public tables restored into throwaway
  PG16 + unfiltered PG17 (prod engine container) with identical row counts;
  REAL remote artifact re-pulled (part + manifest) → 10/10 objects
  sha256-verified. Log: `~/projects/life-os/readiness/rehearsal-20261212/restore-sharded.log`.
