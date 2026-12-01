/**
 * The public support / contact address rendered across player-facing surfaces
 * (legal notices, contact page, PDPL rights copy).
 *
 * ONE definition — swapping the address (e.g. koralink.sa is not registered
 * yet, D-20261124-04) must stay a single-edit change. Life OS worker request
 * D-20261201-01 (run #247).
 *
 * Where the string appears:
 * - PWA message files interpolate it via the `{email}` ICU placeholder in the
 *   legal/contact/support paragraphs (en.json + ar.json — translated prose,
 *   same address).
 * - The mailto CTA on the contact page imports this constant directly.
 * - The API's VAPID push subject has its OWN constant
 *   (apps/api/src/common/constants.ts SUPPORT_CONTACT_EMAIL) — the mailto:
 *   prefix shape is protocol-specific; keep them in sync when swapping.
 */
export const SUPPORT_EMAIL = 'hello@koralink.sa';
