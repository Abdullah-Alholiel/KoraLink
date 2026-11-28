import { assertMoyasarLiveKeySafety } from './moyasar.client';

// D-20261127-02: a LIVE Moyasar secret key must never boot anywhere unless the
// owner flips MOYASAR_LIVE_ALLOWED=true. The guard is NODE_ENV-independent
// (PR-Agent r1/r2 round): production-only gating would let a mis-set NODE_ENV
// — exactly the failure class the guard targets — bypass it silently.
// Fake key shapes below (never real secrets): only the prefix matters to the
// guard; length/suffix are arbitrary and match nothing in any environment.
const LIVE = 'sk_live_x123';
const TEST = 'sk_test_x123';

const getter =
  (env: Record<string, string | undefined>) =>
  (k: string): string | undefined =>
    env[k];

describe('assertMoyasarLiveKeySafety (D-20261127-02)', () => {
  it('(a) sk_live + no allow flag → throws, naming the env var but never the key', () => {
    let err: Error | undefined;
    try {
      assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY: LIVE }));
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeDefined();
    expect(err!.message).toContain('MOYASAR_SECRET_KEY');
    expect(err!.message).toContain('MOYASAR_LIVE_ALLOWED');
    expect(err!.message).not.toContain(LIVE);
  });

  it('(a2) sk_live via the _TEST fallback name → throws naming the fallback var', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY_TEST: LIVE })),
    ).toThrow(/MOYASAR_SECRET_KEY_TEST/);
  });

  it('(a3) sk_live + MOYASAR_LIVE_ALLOWED set to a non-"true" value → throws', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(
        getter({ MOYASAR_SECRET_KEY: LIVE, MOYASAR_LIVE_ALLOWED: 'yes' }),
      ),
    ).toThrow();
  });

  it('(b) sk_live + MOYASAR_LIVE_ALLOWED=true → passes (deliberate go-live)', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(
        getter({ MOYASAR_SECRET_KEY: LIVE, MOYASAR_LIVE_ALLOWED: 'true' }),
      ),
    ).not.toThrow();
  });

  it('(c) sk_test → passes (sandbox keys are always safe)', () => {
    expect(() => assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY: TEST }))).not.toThrow();
  });

  it('(d) NODE_ENV-INDEPENDENT: no env parameter exists — live key still throws (PR-Agent r2 pin)', () => {
    // The guard signature carries no env parameter by design; this pin exists
    // to fail loudly if someone re-adds a NODE_ENV gate.
    expect(assertMoyasarLiveKeySafety.length).toBe(1);
    expect(() => assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY: LIVE }))).toThrow();
  });

  it('(e) no key at all → passes (top-up is flag-gated elsewhere)', () => {
    expect(() => assertMoyasarLiveKeySafety(getter({}))).not.toThrow();
  });

  it('(f) both canonical and _TEST set, canonical is LIVE → canonical wins and throws', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY: LIVE, MOYASAR_SECRET_KEY_TEST: TEST })),
    ).toThrow(/MOYASAR_SECRET_KEY\b/);
  });

  it('(g) both set, canonical is TEST → passes even though _TEST is live-named', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(getter({ MOYASAR_SECRET_KEY: TEST, MOYASAR_SECRET_KEY_TEST: LIVE })),
    ).not.toThrow();
  });

  it('(h) publishable key values never consulted (secret resolution only)', () => {
    expect(() =>
      assertMoyasarLiveKeySafety(getter({ MOYASAR_PUBLISHABLE_KEY: 'pk_live_x123' })),
    ).not.toThrow();
  });
});
