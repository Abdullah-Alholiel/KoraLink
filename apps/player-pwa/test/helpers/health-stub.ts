/**
 * t_73b5b0dd — per-suite /health stub for tests that render the health
 * consumers (login + verify pages).
 *
 * House rule (claude r4): a suite stubs what it consumes — there is NO global
 * fetch default in test/setup.ts. Import `stubHealthFetch` in beforeEach,
 * shape the response with `setHealthResponse` when the suite tests a specific
 * signal, and `vi.unstubAllGlobals()` in afterEach. Non-health URLs always
 * reject: anything else a suite expects must be stubbed by that suite.
 */
import { vi } from 'vitest';

interface HealthState {
    /** true → sms:{enabled:true}; false → sms:{enabled:false}; null → field omitted (older API). */
    smsEnabled: boolean | null;
    turnstileEnabled: boolean;
    /** true → the fetch rejects (health unreachable). */
    fail: boolean;
}

const state: HealthState = { smsEnabled: true, turnstileEnabled: false, fail: false };

/** Shape the NEXT health responses (call before rendering). */
export function setHealthResponse(o: Partial<HealthState>): void {
    Object.assign(state, o);
}

/** Reset to the neutral default: sms on, turnstile off, reachable. */
export function resetHealthResponse(): void {
    state.smsEnabled = true;
    state.turnstileEnabled = false;
    state.fail = false;
}

/**
 * Install the /health-only fetch stub. Returns the vi.fn so a suite can
 * inspect calls or replace implementations wholesale.
 */
export function stubHealthFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/health')) {
            if (state.fail) throw new Error('ECONNREFUSED (health stubbed unreachable)');
            const body: Record<string, unknown> = { status: 'ok' };
            if (state.smsEnabled !== null) body.sms = { enabled: state.smsEnabled };
            body.turnstile = {
                enabled: state.turnstileEnabled,
                siteKey: state.turnstileEnabled ? 'site-key' : null,
            };
            return new Response(JSON.stringify(body), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        throw new Error(`unstubbed fetch ${url} — stub this endpoint in your suite`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}
