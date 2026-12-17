# Run #277 — Program Design (Gates 1-3 compact)

Three small PRs off lane/run277-launch-truth (base staging). One cycle doc covers all;
each PR is an independent squash → one revert unit.

## PR A — API hardening bundle (P2-484 + P2-485 + Reviewer A verified minors)

**Problem.** Chat-photo upload path (PR #381/#382/#383 era) carries four verified
defects: unbounded reaper LEG A; bare `Error` throws mapping to 500; missing
withTimestamp on the avatar write; `StorageNotConfiguredError('venues')` mislabel on
the chat surface (union lacks 'chat').

**Exact API JSON shapes.**
- `POST /media/chat?matchId=<uuid>` with a non-UUID matchId OR an empty file now
  returns `400 {"message":"Invalid upload request.","statusCode":400}` (both
  bad-request-input reasons share ONE generic body — the PWA renders its own
  localized copy, so the English text is a sentinel, not user copy; kept
  generic deliberately so the message never leaks which guard tripped).
  Previously: 500.
- Storage not configured on the chat surface: unchanged 503
  `{"message":"Chat photo storage is not configured.","statusCode":503}` (label only).
- Reaper unchanged externally: returns deleted count; the first tick after deploy may
  return `deleted` capped at ~1000 per leg; remaining orphans reap on the next daily
  tick (37 6 * * *).
- TypeScript signatures: `StorageNotConfiguredError(surface: 'venues' | 'avatars' |
  'disputes' | 'chat')`; `putChatImage(matchId, buf, declaredMime)` unchanged signature;
  `reapOrphanChatAttachments(): Promise<number>` unchanged; LEG A select gains
  `.orderBy(asc(updated_at)).limit(ORPHAN_LEG_LIMIT)` (ORPHAN_LEG_LIMIT = 1000);
  LEG B candidate cap `ORPHAN_CANDIDATE_LIMIT = 2000` (slice before the IN query);
  both bounded loops keep per-object age floor + listFailed/listed accounting.
- withTimestamp: `.set(withTimestamp({ avatar_url: path }))` in setUserAvatar.

**Adapter/hook contracts.** No frontend-facing shape changes (same 4 errors, corrected
statuses); MatchChat.tsx untouched in this PR (P2-488 handles the code-field polish).

**i18n keys.** None (English-only exception messages today; no new user strings).

**Gate 3 checklist.** [✓] No mutation endpoints touched (reaper/avatar write only; the
avatar write is a `.set()` update, no findOne contract). [✓] Frontend types unchanged —
chat upload error handling is status/substring based (verified MatchChat.tsx:292-301),
statuses only improve 500→400. [✓] No adapter changes. [✓] No i18n keys needed.
[✓] Spec updates cover every behavior change (pins listed in 00-status.md).

## PR B — Launch-truth copy (worker request D-20261216-01)

**Problem.** The privacy notice claims SMS/OTP + push are active collection channels;
at launch state they are not (email codes are live; no VAPID keys). A PDPL notice must
describe processing as it runs. Terms lack the free-beta clause the lawyer package asks
about (questions.md Q10).

**Scope.** apps/player-pwa/src/messages/{en,ar}.json only + tripwire test:
1. `legal.privacyDataCategoriesBody6`: SMS sentence → email-code truth (codes sent by
   email at launch).
2. `legal.privacyLawfulBasisBody3`: push mention → "not active at launch; would be
   consent-based and disclosed before enabled" (analytics phrasing pattern).
3. `legal.privacySharingBody1`: push service named as contracted recipient → add the
   not-active-at-launch qualifier; keep Moyasar/SMS/email/Sentry hosting truths.
4. `legal.termsBody5` (launch/beta section EN+AR): add two sentences — venues paid
   offline during the free invite beta (platform not the payment intermediary), and
   beta data may be reset; marked DRAFT via the existing draftBanner (no new banner).
5. `legal.lastUpdatedValue`: 13 November 2026 → 16 December 2026 (material changes).
**Out of scope:** privacySharingBody1/cookiesBody1 sentence-splitting readability
polish (boarded P2-486, P3); PostHog/analytics lines (already honest, PR #379).

**i18n contract.** en.json = ar.json leaf-key parity preserved (1406=1406 → 1406=1406,
zero new keys); AR translations carry identical qualifiers. Tripwire test pins: EN
"email" + "not active at launch" in lawful-basis; no "SMS" in data-categories body6;
AR "البريد الإلكتروني" in body6; beta clause EN "offline" + AR "خارج التطبيق";
lastUpdatedValue "16 December 2026" both locales.

## PR C — Robots + OG metadata (worker request D-20261216-02)

**Problem.** Shared invite links render a bare card; crawlers get no directives.
**Scope.** apps/player-pwa:
1. `src/app/robots.ts` — Next MetadataRoute: `disallowAllWhileBeta` env flag
   (`NEXT_PUBLIC_INDEXING_ENABLED`, default '' = noindex) → `disallow: '/'` while
   unset; when set → allow `/` + disallow `/api/`; sitemap pointer when allowed.
2. `src/app/[locale]/layout.tsx` — `metadataBase: new URL(env.NEXT_PUBLIC_APP_URL)`
   + `openGraph.images = [{ url: '/og-default.png', width: 1200, height: 630, alt }]`
   (single brand card both locales — EN text readable by AR audience, Arabic OG
   rendering unreliable across link apps; one card = one cached asset).
3. `public/og-default.png` — generated brand-green (theme #254132) 1200×630 card,
   DejaVuSans-Bold, PIL script committed under scripts/.
4. `.env.example` line documenting the flag.
**Out of scope:** sitemap.ts (beta = noindex; lands with the indexing flip),
per-page OG images, DNS/hosts (worker constraint).
**Gate 3 checklist.** [✓] No API surface. [✓] env.mjs: flag consumed ONLY inside
robots.ts via process.env (zero-context server file) — no new client env entry needed;
documented in .env.example. [✓] i18n: og alt text from existing `app.metaDescription`
keys? — NO: alt = plain-English brand line, not user copy (no i18n keys needed).
[✓] Robots tripwire pins in test/robots-metadata.test.ts.
