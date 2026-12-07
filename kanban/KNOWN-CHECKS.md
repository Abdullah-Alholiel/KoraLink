# KoraLink Known Checks — post-merge/deploy verification ledger (D-20261204-13 C1)

Rule (factory-loop skill, Phase 0 step 8 + Phase 5 step 0): every merge+deploy appends a row;
at run start the factory dispositions every overdue `open` row BEFORE picking build work.
Statuses: `open` (due not reached or not yet checked) · `ok` (checked, healthy — put evidence in result) ·
`problem` (checked, broken — becomes a board row same-run) · `owner` (owner-only check; counted, not actionable).

| id | added | shipped what (PR/commit) | what to look at | due (UTC) | status | result |
|---|---|---|---|---|---|---|
| KC-1 | 2026-12-03 | Oracle bucket canary (ledger capture C-088cb2f6) | owner-only check: bucket probe per the capture | 2026-11-30 | owner | overdue as of 12-03 intake; owner-only — awaiting Abdullah |
| KC-2 | 2026-12-05 | PR #348 squash `5eaa10d0` (P2-442/443 fee/series truth) | staging PWA serves the new footer: `:3000/ar/host` carries رسوم المنصة + Arabic plural forms; `:3000/en/host` carries "Platform fee"/"per week"; PWA restart healthy | 2026-12-06 | ok | run #254 live probe 02:0xZ: both locales 200 with the new strings; PWA Ready 221ms post-restart; merged-tree suite 5/5 |
| KC-3 | 2026-12-05 | PR #350 squash `1164584e` (P2-441 live-margin) | staging serves the live-margin wiring: `/api/v1/settings/public` carries `platform_margin_sar`; PWA host chunk references it; API health 200 | 2026-12-06 | ok | run #256 01:19Z: settings/public → `"platform_margin_sar": 5`; /en/host 200 (chunk-wired); API health 200; merged-tree suites green (lawyer-docs-truth 4/4, bash -n, tombstone present) |
| KC-4 | 2026-12-06 | PR #352 squash `26dab762` (P2-445 venue map) | staging serves the map: /en/clubs + /ar/clubs 200 with the Map/List toggle; built chunk carries `tile.openstreetmap.org`; authed GET /venues rows carry lat/lng (4/4); API restarted 02:5xZ (stale-code fix), health 200 | 2026-12-07 | ok | run #257 15:2xZ: /en/clubs + /ar/clubs both 200; served chunk `8655.*.js` carries `tile.openstreetmap.org`; DB probe 4/4 approved venues with coords |
| KC-5 | 2026-12-06 | PR #354 squash `0c5f97b3` (P2-450 consent record, migration 0063) | staging DB users table carries terms_accepted_at (timestamptz) + terms_version (varchar); a real verify-otp login stamps both columns; API dist carries termsVersion; API health 200 after restart | 2026-12-07 | ok | run #258 01:26Z REAL E2E: email send-otp 202 → Redis code → verify-otp 200 → users row stamped terms_accepted_at=2026-12-07T01:26:13Z terms_version=2026-12; API dist carries termsVersion; health 200 |