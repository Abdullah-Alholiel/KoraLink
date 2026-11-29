/**
 * Minimal Moyasar REST client (P0-2 sandbox slice, run #169).
 *
 * Scope: ONLY the server legs of the hosted-form flow — fetch a payment for
 * verification. Card data NEVER flows through this server (the browser-hosted
 * form tokenizes directly against api.moyasar.com); a server-side card-field
 * create is deliberately NOT implemented (the Moyasar API rejects card-less
 * server creates anyway — probed live 2026-10-27, 400 source.* missing).
 *
 * Secret key handling: never logged, never returned; rides only in the Basic
 * auth header. Keys resolve with a canonical-name-first fallback so go-live is
 * an env flip (set MOYASAR_SECRET_KEY on Render), not a code change:
 *   MOYASAR_SECRET_KEY ?? MOYASAR_SECRET_KEY_TEST
 *   MOYASAR_PUBLISHABLE_KEY ?? MOYASAR_PUBLISHABLE_KEY_TEST
 */

export const MOYASAR_API_BASE = 'https://api.moyasar.com/v1';

export interface MoyasarPayment {
  id: string;
  status: string;
  /** Smallest currency unit (halalas for SAR). */
  amount: number;
  currency: string;
  /** Echoed create-time description — the app binds payments to intents via `wallet-topup:<intentId>`. */
  description?: string | null;
  source?: {
    type?: string;
    company?: string;
    message?: string | null;
  } | null;
  source_message?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** Non-2xx from the Moyasar API — carries the HTTP status for mapping. */
export class MoyasarHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'MoyasarHttpError';
  }
}

/**
 * Fetches a payment record from Moyasar with the secret key (Basic auth).
 * This is the verify step's ONLY source of truth — client redirects and
 * on_completed callbacks are hints, never authority.
 *
 * A browser-shaped User-Agent is sent on every call: Cloudflare fronts
 * api.moyasar.com and 403s (error 1010) default client UAs on some legs
 * (verified on the sandbox — see koralink-factory-loop references/psp-moyasar.md).
 */
export async function fetchMoyasarPayment(
  secretKey: string,
  paymentId: string,
): Promise<MoyasarPayment> {
  const res = await fetch(
    `${MOYASAR_API_BASE}/payments/${encodeURIComponent(paymentId)}`,
    {
      // Claude tier-C MINOR-11 (run #223): a hung Moyasar call must not pin a
      // worker (the webhook path now depends on this client too). 15s is far
      // above p99 for a payment GET; on abort, MoyasarHttpError-style callers
      // see a plain fetch AbortError → retried by verify UX / webhook redelivery.
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization:
          'Basic ' + Buffer.from(`${secretKey}:`).toString('base64'),
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      },
    },
  );
  if (!res.ok) {
    throw new MoyasarHttpError(
      res.status,
      `Moyasar payment fetch failed (HTTP ${res.status})`,
    );
  }
  return (await res.json()) as MoyasarPayment;
}

/**
 * Lists recent payments from Moyasar (GET /v1/payments, secret key Basic auth).
 *
 * Sweep-discovery source for the top-up reconcile (run #189): the sandbox
 * contract was live-probed 2026-11-05 — response shape `{ payments: [...] }`,
 * max 100/page; the `q=` query parameter was IGNORED server-side on the probe
 * and Moyasar exposes no documented server-side `description` filter, so the
 * description→payment narrowing happens CLIENT-SIDE here via the optional
 * `query` substring filter. Newest-first order is assumed (probe's newest
 * entries were E2E test payments from Oct 27) but never relied upon — the
 * reconcile matches by description, not position.
 */
export interface MoyasarPaymentList {
  payments: MoyasarPayment[];
}

export async function listMoyasarPayments(
  secretKey: string,
  query?: string,
): Promise<MoyasarPayment[]> {
  const url = new URL(`${MOYASAR_API_BASE}/payments`);
  url.searchParams.set('limit', '100');
  if (query) url.searchParams.set('q', query);
  const res = await fetch(url.toString(), {
    headers: {
      Authorization:
        'Basic ' + Buffer.from(`${secretKey}:`).toString('base64'),
      Accept: 'application/json',
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    },
  });
  if (!res.ok) {
    throw new MoyasarHttpError(
      res.status,
      `Moyasar payment list failed (HTTP ${res.status})`,
    );
  }
  const body = (await res.json()) as MoyasarPaymentList;
  const payments = body.payments ?? [];
  if (!query) return payments;
  const needle = query.toLowerCase();
  return payments.filter(
    (p) => (p.description ?? '').toLowerCase().includes(needle),
  );
}

/** Resolves the verification secret key (canonical env name first). */
export function resolveMoyasarSecretKey(get: (key: string) => string | undefined): string | null {
  return get('MOYASAR_SECRET_KEY') ?? get('MOYASAR_SECRET_KEY_TEST') ?? null;
}

/**
 * D-20261127-02: boot guard against accidentally going live with real money.
 *
 * Throws when the resolved secret key (same canonical-first resolution as
 * resolveMoyasarSecretKey) is a LIVE key (`sk_live_`), unless the owner has
 * explicitly opted in with MOYASAR_LIVE_ALLOWED=true. The check is
 * NODE_ENV-INDEPENDENT (PR-Agent r1/r2): a live key must never boot anywhere —
 * dev, staging, or an env whose NODE_ENV is unset/misspelled is precisely the
 * misconfiguration this guard exists to catch, and a NODE_ENV gate would let
 * those boot silently. The secret value itself is NEVER included in the error
 * — only the env var names. No key at all passes (top-up is flag-gated
 * elsewhere). Call from main.ts next to assertEmailDelivery (before listen).
 */
export function assertMoyasarLiveKeySafety(
  get: (key: string) => string | undefined,
): void {
  const secretKey = resolveMoyasarSecretKey(get);
  if (!secretKey || !secretKey.startsWith('sk_live_')) return;
  if (get('MOYASAR_LIVE_ALLOWED') === 'true') return;
  const source = get('MOYASAR_SECRET_KEY') ? 'MOYASAR_SECRET_KEY' : 'MOYASAR_SECRET_KEY_TEST';
  throw new Error(
    `${source} resolves to a Moyasar LIVE secret key but MOYASAR_LIVE_ALLOWED is not 'true' — refusing to boot (set MOYASAR_LIVE_ALLOWED=true to go live deliberately)`,
  );
}

/** Resolves the publishable (client-form) key (canonical env name first). */
export function resolveMoyasarPublishableKey(get: (key: string) => string | undefined): string | null {
  return (
    get('MOYASAR_PUBLISHABLE_KEY') ??
    get('MOYASAR_PUBLISHABLE_KEY_TEST') ??
    null
  );
}
