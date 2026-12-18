# KoraLink — Processors, Data Locations & Transfers

*Prepared by the engineering team for legal review — facts only, no legal conclusions.*
*Refreshed 2026-12-03 (kanban card t_1d638d90; prior refresh 2026-11-30, factory run
#245, Life OS worker request D-20261130-02).*
*Every row cites the product source of truth (`apps/player-pwa/src/messages/en.json`,
`legal` namespace) or an owner decision ID.*

## 1. Processors

| Processor | Service | Data shared | Location | Disclosure in app copy |
|---|---|---|---|---|
| **Moyasar** | Card payment processing (wallet top-up) | Payment reference, amount, card token. **Full card numbers and CVC never reach KoraLink servers** — the card form is Moyasar-hosted | KSA (SAMA-licensed per Moyasar's public statements — *verify*) | `privacySharingBody1`, `termsPaymentsBody2` |
| **Unifonic** | SMS one-time-code delivery | Phone number, one-time code | KSA company | `privacySharingBody1` — **configured in code, not active in production on 2026-12-02; owner decision pending** (production has no SMS provider; sign-in opens on Email) |
| **Brevo** | Transactional email (email one-time code, notifications) | Email address | EU (Brevo SAS) | `privacySharingBody1` |
| **Push notification service** | Web push (VAPID) | Push token, device identifier, notification payload | Provider-operated (region per provider contract — *confirm*) | `privacySharingBody1` (unnamed in copy) |
| **Sentry** | Crash / error monitoring | Error payloads (may contain data fragments) | **EU** (`de.sentry.io`, project region pinned) | `privacySharingBody1`, `privacyCookiesBody1` |
| **PostHog** | Product analytics (page views, user actions; session recording disabled) | Pseudonymous IDs + app events | **EU cloud** (`eu.i.posthog.com`, code default since 2026-12-17; was US) — **OFF at launch**, consent-gated if ever enabled | `privacySharingBody1`, `privacyCookiesBody1` |

### Analytics at launch — the key is intentionally empty

Owner decision **D-20261124-03** (2026-11-27): *launch with the PostHog key empty*;
MFA, promo codes and blackout shape are parked until after launch.

Engineering verification (2026-11-30):

- `apps/player-pwa/src/providers/ObservabilityProvider.tsx:44-46` — `initPostHog()`
  returns immediately when `NEXT_PUBLIC_POSTHOG_KEY` is empty
  (`if (!key || typeof window === 'undefined') return;`), so **no analytics events
  are sent while the key is empty**.
- `autocapture: false` and `disable_session_recording: true` are set at init
  (`ObservabilityProvider.tsx:53-54`) — no automatic event capture and no session
  recording even once the key is set.
- The PostHog key is a **build-time baked** `NEXT_PUBLIC_*` value
  (`apps/player-pwa/.env.local`), so enabling analytics is a **redeploy**, not a
  runtime toggle.

**Consequence for the lawyer:** since 2026-12-14 the privacy copy says analytics are
**not active at launch** and that, if ever switched on, they would run on PostHog's
**EU cloud**, be collected only with consent, and be disclosed first (the in-code host
default is `eu.i.posthog.com`; consent banner gates any init). Q5/Q6 in `questions.md`
ask whether that wording is enough and what must happen before enabling it.

## 2. Hosting and data locations — production is inside the Kingdom

| Layer | Where it runs today (production) | Notes |
|---|---|---|
| Web app (PWA) | **Riyadh, KSA** — VPS, Coolify `release/v4` | Cutover completed 2026-11-16; `release/v4` live since 2026-12-16 (verified 2026-12-18, commit `f04392b3`) |
| API + primary database (PostgreSQL) | **Riyadh, KSA** — same VPS | Primary DB verified live (prod `/health` commit probes + instance metadata `me-riyadh-1`, re-checked 2026-12-18) |
| Object storage (avatars, venue photos, dispute evidence) | **Riyadh, KSA** — same VPS (co-located) | **VERIFIED 2026-12-18** (was flagged UNVERIFIED 2026-12-08): production runs its own self-hosted S3 storage (SeaweedFS, Coolify service `koralink-prod-storage`) on the same Riyadh VPS since the 2026-12-16 `release/v4` deploy, internal network only; the production API carries the full storage settings. Venue photos, chat photos and dispute evidence store there; **avatar uploads are switched off** in production. Zero files stored on 2026-12-18 (no venues yet). Encrypted offsite copy of these buckets: see the offsite row below. |
| Nightly database backups | **Riyadh, KSA** — same VPS | `scripts/db-backup-prod.sh`, 30-day retention, restored-and-verified drill (run #239) |
| Offsite encrypted backup | **Outside the Kingdom** — private GitHub repository | **LIVE since 2026-12-02**: every night at 04:00 UTC a full database dump is encrypted with age (X25519) and pushed to the private repo; the copy is decrypted and byte-verified after each push (roundtrip + remote verify). The dump therefore **already leaves the Kingdom nightly** — the transfer decision is the lawyer's, see Q7. The same repository also receives an encrypted copy of the uploaded-media buckets (staging since 2026-12-06; production: one manual copy 2026-12-18, remote-verified and restore-tested, nightly schedule to be switched on before the first venue). The private encryption key is held **with the owner**; no further detail is disclosed here. |
| Crash reporting | EU (Sentry) | See processors above |
| Transactional email | EU (Brevo) | See processors above |
| Product analytics | EU cloud (PostHog) if ever enabled | **Off at launch** — see §1 |

Legacy hosting (Render US-West, Vercel, Neon US-West) **retired at the 2026-11-16
cutover** and no longer serves production traffic. The privacy copy was corrected to
match by PR #318 (run #241-era) and is pinned by
`apps/player-pwa/test/p218-legal-truth-pins.test.ts`.

## 3. Where personal data leaves the Kingdom

Per the app's own transfer language (`privacyTransfersBody1`, EN + AR):

> "Our primary hosting and databases run on servers inside the Kingdom (Riyadh). Some
> processors (for example push, email or crash reporting) may process data abroad;
> where that happens we rely on the transfer mechanisms permitted by PDPL (such as
> risk assessment, contractual safeguards, or your consent) and keep a record of such
> transfers."

Engineering's read of the current transfer set:

1. **Brevo (EU)** — email address + one-time codes + notification content.
2. **Sentry (EU)** — error payloads, which may incidentally contain user identifiers.
3. **Push provider** — push token + device identifier + message content, **only once
   push is switched on** (not active at launch).
4. **PostHog (EU)** — pseudonymous identifiers + app events, **only if the key is
   enabled and the user consents** (off at launch).
5. **Offsite backup (outside the Kingdom)** — **LIVE since 2026-12-02**: a full
   database dump, encrypted with age (X25519), pushed nightly (04:00 UTC) to a
   private GitHub repository and byte-verified after each push. This is the largest
   transfer: it contains the whole user database, and it **already happens every
   night**. **The lawyer must rule on it (Q7); if ruled unacceptable, engineering
   will switch the backup target and re-verify.**

## 4. In-app data rights (already implemented)

Per the privacy notice (`privacyRight1`–`privacyRight8`, `privacyRetentionBody6`):

- **Access** — user can obtain a readable copy of their personal data.
- **Rectification** — correct inaccurate or incomplete data.
- **Erasure** — request deletion; account deletion erases or irreversibly anonymises
  personal data.
- **Restriction** — suspend processing while a dispute or correction is open.
- **Portability** — machine-readable export.
- **Objection** — object to processing based on legitimate interests.
- **Automated decision-making** — no decisions based solely on automated processing.
- **No waiver** — rights cannot be waived; exercising them carries no penalty.

Engineering note: the rights tooling is **built and live-verified** (data-deletion /
anonymisation, export, restore, purge — PDPL-rights family). The **operational**
gap is the channel: `hello@koralink.sa` does not work yet — the domain `koralink.sa`
is not registered (checked 2026-12-18); registering it is a pending owner step
(Q4 in `questions.md`).
