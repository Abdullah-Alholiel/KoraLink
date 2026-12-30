# Production uploads storage + offsite backup (D-20261207-03)

Owner default executed 2026-12-18 under the delegated-session authorization
("add prod storage + backup before the first venue"). Owner reviews 2026-12-22/23.

## 1. What production uses today (verified live 2026-12-18)

| Item | Value (names / non-secret only) | How checked |
|---|---|---|
| Storage service | Coolify service `koralink-prod-storage` → container `seaweedfs-rrr1a0imysnvdxxm4ufmaexc` (SeaweedFS 4.50, healthy), volume `rrr1a0imysnvdxxm4ufmaexc_koralink-prod-s3-data` | `docker ps`, `docker inspect` |
| Network | Coolify docker network only — **no host port** | `docker inspect` |
| Buckets | `koralink-venues`, `koralink-avatars` — both empty (0 venues, 0 avatars on prod) | `weed shell` `s3.bucket.list` |
| Prod API settings | `S3_ENDPOINT` (= `http://seaweedfs-rrr1a0imysnvdxxm4ufmaexc:8333`), `S3_REGION=us-east-1`, `S3_BUCKET_VENUES`, `S3_BUCKET_AVATARS`, `S3_ACCESS_KEY` (set), `S3_SECRET_KEY` (set) | `docker inspect` names + set/empty only |
| Region | VPS in Oracle `me-riyadh-1` (AD-1) — the privacy notice line "production hosting, database and object storage run on servers inside the Kingdom (Riyadh)" is TRUE | OCI instance metadata |

Behaviour that follows from the code (`apps/api/src/common/storage/storage.service.ts`):

- Venue photos, chat images and dispute attachments: **ON** (the S3 env is complete, so
  the storage paths are live; no separate flag).
- Avatars: **OFF** — `AVATAR_UPLOAD_ENABLED` is unset on prod
  (`users.controller.ts` → `403 Avatar upload is not enabled.`). Leave it off until the
  owner decides; turning it on = add `AVATAR_UPLOAD_ENABLED=true` to the Coolify API env +
  redeploy the API.

## 2. Offsite backup for prod uploads

`scripts/uploads-offsite-push-prod.sh` wraps the existing staging backup
(`scripts/uploads-offsite-push.sh`) with:

- the prod S3 settings read from the **running** prod API container at run time
  (0600 temp file, removed on exit — no copy of the prod keys on disk);
- the storage endpoint rewritten to the storage container's current IP on the shared
  Coolify network (the host cannot resolve docker DNS names);
- `UPLOADS_OFFSITE_LABEL=prod` → archives `koralink-uploads-prod-<stamp>` under
  `uploads-prod/YYYY/MM/` in the same private backup repo (`GH_BACKUP_REPO`), same age
  key as the DB + staging uploads offsite;
- its own state dir `/home/ubuntu/backups/koralink-uploads-prod/.offsite` (own lock,
  cache, `last-success`);
- restore check B (canary write) **off** by default — it would write into the prod
  venues bucket.

### 2a. Install the nightly timer (needs an approved session — the claude-hermes guard
asks before writing under `~/.config/systemd`)

`~/.config/systemd/user/koralink-uploads-offsite-prod.service`:

```ini
[Unit]
Description=KoraLink PROD uploads offsite encrypted backup push (D-20261207-03)
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=/bin/bash /home/ubuntu/projects/koralink/scripts/uploads-offsite-push-prod.sh
```

`~/.config/systemd/user/koralink-uploads-offsite-prod.timer`:

```ini
[Unit]
Description=Nightly PROD uploads offsite backup (05:37 UTC, 50 min after the staging 04:47 slot)

[Timer]
OnCalendar=*-*-* 05:37:00
Persistent=true

[Install]
WantedBy=timers.target
```

Both uploads backups push per-file commits to the same backup repo. The staging run
takes ~5 s today; if it ever grows close to 50 min, move this slot later so the two
never push at once (a concurrent push fails loud with `UPLOADS OFFSITE FAIL`, it does
not corrupt).

Then: `systemctl --user daemon-reload && systemctl --user enable --now koralink-uploads-offsite-prod.timer`.
Rollback: `systemctl --user disable --now koralink-uploads-offsite-prod.timer` and delete
the two unit files. The backup repo copies are append-only; nothing in prod changes.

The unit runs the script from the shared checkout; the script must be present on the
branch that checkout is on (it lands on `staging` with this PR).

## 3. Restore check (prod)

Run 2026-12-18 by the delegated session: archive part of
`koralink-uploads-prod-20261218-050609` fetched via `git/blobs` = byte-identical to the
local ciphertext; manifest of `…-050507` decrypted from its git blob
(`{"buckets":["koralink-venues","koralink-avatars"],"objects":[]}` — prod holds 0
objects, so the restore proves the pipeline, not a data volume). Procedure:

**Always fetch through the git blob endpoint.** GitHub's `contents/` API (raw and
base64) charset-detects small binary files and can serve them transcoded (seen
2026-12-18 on ~300-byte age files); `git/blobs/<sha>` returns the stored bytes.

```bash
REPO=$(grep -m1 '^GH_BACKUP_REPO=' ~/.config/koralink/offsite.env | cut -d= -f2-)
D=$(mktemp -d)
DIR=uploads-prod/YYYY/MM
gh api "repos/$REPO/contents/$DIR" --jq '.[] | .name + " " + .sha'   # pick newest <stamp>
blob() { gh api "repos/$REPO/git/blobs/$1" -H 'Accept: application/vnd.github.raw'; }
for sha in <part shas in part order>; do blob "$sha" >> "$D/a.age"; done
blob <manifest sha> > "$D/m.age"
age -d -i ~/.config/koralink/koralink-offsite.key "$D/a.age" > "$D/a.tar.gz"
age -d -i ~/.config/koralink/koralink-offsite.key "$D/m.age" > "$D/m.json"
mkdir "$D/x" && tar -xzf "$D/a.tar.gz" -C "$D/x"
# every manifest row: file exists under $D/x/<bucket>/<key> with the same sha256
```

To put objects back into a bucket: `aws s3 cp --recursive "$D/x/<bucket>" s3://<bucket>/`
(endpoint = storage container IP:8333, prod S3 keys from the Coolify API env), in an
owner-approved window.

## 4. Still open

- Nightly timer install (§2a) — prepared, not installed (guard requires an approved session).
- Watchdog freshness for the prod copy: `uploads-offsite-freshness.sh` watches the staging
  state dir only; add the prod state dir in a follow-up.
- Avatars on prod stay OFF (owner product call).
