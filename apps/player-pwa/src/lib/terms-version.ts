/**
 * Terms-of-service version stamp (D-20261206-01, run #257 — Life OS worker
 * request; PDPL signup consent record).
 *
 * The login screen shows the terms/privacy accept line; the version string
 * below identifies WHICH text the user saw. It rides every verify-OTP call
 * (phone + email) and is stamped server-side as
 * `users.terms_accepted_at` + `users.terms_version` (migration 0063).
 *
 * Bump the version whenever the legal text materially changes — the stamp
 * refreshes on each user's next login (latest acceptance wins). One
 * definition: swapping the version is a single-edit change (same pattern as
 * support-contact.ts, D-20261201-01).
 */
export const TERMS_VERSION = '2026-12';
