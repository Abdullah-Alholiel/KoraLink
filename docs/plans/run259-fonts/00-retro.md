# Run #259 — D-20261207-02 self-hosted fonts (next/font/local)

## Gate 0 retro (area audit)
- `next/font/google` was used in exactly ONE file: `apps/player-pwa/src/app/[locale]/layout.tsx:2`
  (Outfit latin 300-800, Tajawal arabic+latin 300-800, both `display: swap`, CSS vars
  `--font-outfit`/`--font-tajawal` consumed by `globals.css:83,87` + `tailwind.config.ts:20-21`).
- Zero test/admin/other references (grep across apps/*/src + test/ — only layout.tsx).
- Motivation: two run-#258 CI gate failures were the next/font Google fetch inside CI
  (`TypeError: Cannot read properties of null (reading '1')`, runs 47731069280/47731774973);
  the same fetch inside the Coolify production build would block the `go v4` sitting
  (worker request D-20261207-02, Life OS worker 2026-12-07).

## Gates 1-3 (compact program design)
- Problem: build-time network dependency on fonts.googleapis.com; offline/air-gapped CI and
  prod image builds fail or flake on it.
- Scope: replace with `next/font/local` + committed, subset woff2 files; EN+AR rendering
  unchanged (same families, same weights, same CSS variables, same `display: swap`).
- Out of scope: admin fonts (none), landing drafts (static HTML, separate), CSP (fonts are
  bundled by next/font — served same-origin from /_next/static/media, `font-src 'self'`
  already covers it).
- Files: layout.tsx (import + two localFont decls), 6 new woff2 in `src/fonts/`, OFL.txt.

## Font sourcing + pipeline (reproducible)
- Masters downloaded from google/fonts (OFL): `ofl/outfit/Outfit[wght].ttf` (variable),
  `ofl/tajawal/Tajawal-{Light,Regular,Medium,Bold,ExtraBold}.ttf` (statics — no fvar; the
  google "variable" delivery of Tajawal is synthesized per-weight, so next/font/google also
  served static instances).
- Pipeline: fontTools varLib.instancer `wght=300:800` (Outfit only) → pyftsubset
  `--unicodes=<google's latin / arabic+latin ranges> --flavor=woff2 --layout-features=*`
  (ALL shaping features kept: init/medi/fina/rlig/ccmp/liga — Arabic joins verified).
- Sizes: outfit-latin-var 38,916 B; tajawal-{300,400,500,700,800} 17-19 KB each (~128 KB total).

## Gate 3 contract checklist
- [x] Same CSS variables emitted (`--font-outfit`, `--font-tajawal`) — globals.css/tailwind untouched
- [x] Same weight ladder (Outfit 300-800 variable axis; Tajawal static 300/400/500/700/800 declared per file)
- [x] `display: swap` preserved on both
- [x] Arabic glyph coverage verified post-subset (ا م ب ي + ARABIC COMMA + LAM-ALEF base present;
      GSUB init/medi/fina/rlig present)
- [x] Acceptance: `grep -rn "next/font/google" apps/` → zero hits
- [x] i18n: no new user-facing strings (no i18n keys needed)

## Gate 4 verification (worktree, real npm ci)
- `npx tsc --noEmit` (apps/player-pwa, includes test/) → 0 errors
- `npx turbo run build --concurrency=1 --force` → **3 successful, 3 total** (uncached, 3m30s)
- `npx vitest run` → **202 files / 1501 tests passed**
- Build artifacts: all 6 woff2 in `.next/static/media/` byte-identical to committed sources
  (no Google fetch happened — fonts came from `src/fonts/`)
