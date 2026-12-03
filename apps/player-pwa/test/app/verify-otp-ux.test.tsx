/**
 * Regression tests — email/phone OTP verify screen.
 *
 * 2026-09-10 401/429 incident: user submitted STALE digits after a resend → 401,
 * then hit Resend inside the server's 60s cooldown → 429.
 * 2026-11-29 owner report (iPhone, production): the iOS keyboard suggestion
 * ("From Mail"/"From Messages") filled ONE digit (no one-time-code autocomplete,
 * maxLength=1 truncated the multi-char input event), and nothing auto-submitted
 * after the 6th digit.
 *
 * Guards here:
 *  1. Arabic-Indic digits (٠-٩) normalize to ASCII — Arabic keyboards work.
 *  2. Pasting a full 6-digit code distributes across all boxes.
 *  3. A multi-character input event (iOS autofill/OEM "fill code") spreads
 *     across all boxes instead of truncating to one digit.
 *  4. Boxes advertise autoComplete="one-time-code" and accept 6 chars
 *     (maxLength must not cut the value before the handler sees it).
 *  5. Completing the 6th digit auto-submits EXACTLY ONCE — no button press.
 *  6. A wrong code does NOT resubmit until a digit changes (no loop); the
 *     identical string stays blocked (manual Verify is the fallback).
 *  7. Offline: no submit; when connectivity returns, the waiting code submits.
 *  8. A failed verify CLEARS the boxes (stale digits would fail again).
 *  9. 401 → otpFailed copy; 429 → rateLimited copy (classified, not generic).
 * 10. Resend clears the boxes (the previous code is dead once resent).
 * 11. Resend countdown starts at 60s on mount (matches server OTP_COOLDOWN_MS).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import { FetchError } from '@/lib/fetcher';
import VerifyPage from '@/app/[locale]/(auth)/verify/page';
import { resetHealthResponse, stubHealthFetch } from '../helpers/health-stub';

const pushMock = vi.fn();
// Hoisted so the module-mock factory can read it per test (offline case).
const onlineState = vi.hoisted(() => ({ value: true }));

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
    usePathname: () => '/en/verify',
    useSearchParams: () => new URLSearchParams('email=tester%40gmail.com'),
}));

// Same contract as the real hook (initial value + online/offline events driving
// a re-render) but seeded/controllable per test via `onlineState.value`.
vi.mock('@/hooks/useOnlineStatus', async () => {
    const React = await import('react');
    return {
        useOnlineStatus: () => {
            const [online, setOnline] = React.useState(onlineState.value);
            React.useEffect(() => {
                const goOnline = () => {
                    onlineState.value = true;
                    setOnline(true);
                };
                const goOffline = () => {
                    onlineState.value = false;
                    setOnline(false);
                };
                window.addEventListener('online', goOnline);
                window.addEventListener('offline', goOffline);
                return () => {
                    window.removeEventListener('online', goOnline);
                    window.removeEventListener('offline', goOffline);
                };
            }, []);
            return online;
        },
    };
});

vi.mock('@/lib/fetcher', async () => {
    const actual = await vi.importActual<typeof import('@/lib/fetcher')>('@/lib/fetcher');
    return {
        ...actual,
        fetcher: vi.fn(),
    };
});

import { fetcher } from '@/lib/fetcher';
const fetcherMock = vi.mocked(fetcher);

function renderPage() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VerifyPage />
            </NextIntlClientProvider>
        </QueryClientProvider>,
    );
}

/** The 6 OTP boxes, in order. */
function boxes() {
    return screen.getAllByRole('textbox') as HTMLInputElement[];
}

function fillBoxes(digits: string[]) {
    const inputs = boxes();
    digits.forEach((d, i) => fireEvent.change(inputs[i], { target: { value: d } }));
}

/** Verify-otp requests only (excludes /users/me and sends). */
function verifyCalls() {
    return fetcherMock.mock.calls.filter(([url]) => url === '/auth/email/verify-otp');
}

/** Let pending effects/mutation state transitions flush. */
async function flush() {
    await act(async () => {});
}

beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps QUEUED once-implementations (mockRejectedValueOnce
    // etc.) — they leak into the next test and corrupt its fetcher contract.
    // mockReset wipes the queue; each test queues exactly what it consumes.
    fetcherMock.mockReset();
    onlineState.value = true;
    // t_73b5b0dd: the verify page consumes /health (captcha signal) — stub it
    // so the page's health fetch never hits the network in jsdom.
    resetHealthResponse();
    stubHealthFetch();
});
afterEach(() => vi.unstubAllGlobals());

describe('verify page — OTP entry', () => {
    it('normalizes Arabic-Indic digits to ASCII in the boxes', () => {
        renderPage();
        const inputs = boxes();
        fireEvent.change(inputs[0], { target: { value: '٤' } });
        expect(inputs[0].value).toBe('4');
        fireEvent.change(inputs[1], { target: { value: '٩' } });
        expect(inputs[1].value).toBe('9');
    });

    it('distributes a pasted 6-digit code across all boxes', async () => {
        // Full code arrival auto-submits (2026-11-29 contract) — queue the
        // verify round-trip the auto-submit consumes (health stub armed the
        // page online; no live network in jsdom).
        fetcherMock.mockResolvedValueOnce({ isNewUser: false, token: 'jwt' });
        renderPage();
        const inputs = boxes();
        fireEvent.paste(inputs[0], {
            clipboardData: { getData: () => '482913' },
        });
        expect(inputs.map((i) => i.value).join('')).toBe('482913');
        // Let the auto-submit mutation settle inside the test that caused it.
        await act(async () => {
            await Promise.resolve();
        });
    });

    it('normalizes Arabic-Indic digits in a pasted code', async () => {
        fetcherMock.mockResolvedValueOnce({ isNewUser: false, token: 'jwt' });
        renderPage();
        const inputs = boxes();
        fireEvent.paste(inputs[0], {
            clipboardData: { getData: () => '١٢٣٤٥٦' },
        });
        expect(inputs.map((i) => i.value).join('')).toBe('123456');
        await act(async () => {
            await Promise.resolve();
        });
    });

    it('spreads a MULTI-CHARACTER input event across all boxes (iOS suggestion)', async () => {
        // The iOS keyboard suggestion inserts the whole code into the focused
        // box as ordinary input — an input/change event, NOT a paste event.
        // maxLength=1 + slice(-1) used to keep only one digit.
        fetcherMock.mockResolvedValueOnce({ isNewUser: false, token: 'jwt' });
        renderPage();
        const inputs = boxes();
        fireEvent.change(inputs[0], { target: { value: '482913' } });
        expect(inputs.map((i) => i.value).join('')).toBe('482913');
        // Focus advanced to the last filled box.
        expect(document.activeElement).toBe(inputs[5]);
        await act(async () => {
            await Promise.resolve();
        });
    });

    it('a FULL-LENGTH multi-char arrival restarts at box 0 (PR-Agent r1)', async () => {
        // Partial manual entry first (focus sits on box 3), then the full
        // iOS suggestion lands in THAT box: the suggestion IS the whole code,
        // so it must overwrite the stale partial from box 0 — spreading from
        // box 3 would misplace it and never complete.
        fetcherMock.mockResolvedValueOnce({ isNewUser: false, token: 'jwt' });
        renderPage();
        const inputs = boxes();
        fillBoxes(['1', '2']); // typed 2 digits; focus on box 3
        fireEvent.change(inputs[2], { target: { value: '482913' } });
        expect(inputs.map((i) => i.value).join('')).toBe('482913');
        await act(async () => {
            await Promise.resolve();
        });
    });

    it('normalizes Arabic-Indic digits in a multi-character input event', () => {
        renderPage();
        const inputs = boxes();
        // Autofill into box 3 spreads FROM the focused index: 4 digits land in
        // boxes 3-6 (boxes 1-2 stay untouched). The boxes show ASCII values —
        // Arabic-Indic input normalized.
        fireEvent.change(inputs[2], { target: { value: '١٢٣٤' } });
        expect(inputs.map((i) => i.value).join('')).toBe('1234');
    });

    it('boxes advertise one-time-code autocomplete and do not truncate autofill', () => {
        renderPage();
        const inputs = boxes();
        for (const input of inputs) {
            expect(input.getAttribute('autocomplete')).toBe('one-time-code');
            expect(input.getAttribute('maxlength')).toBe('6');
            expect(input.getAttribute('inputmode')).toBe('numeric');
        }
    });
});

describe('verify page — auto-submit (6th digit = submit)', () => {
    it('autofill then auto-submit: completing the 6th digit fires verify EXACTLY ONCE, no click', async () => {
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Invalid or expired OTP.', 401, 'https://api.test/auth/email/verify-otp'),
        );
        renderPage();
        fillBoxes(['1', '2', '3', '4', '5', '6']);

        await waitFor(() => {
            expect(verifyCalls()).toHaveLength(1);
        });
        // The request carries the joined code for the email channel (assert
        // the parsed body — the options object stringifies with escapes).
        const body = JSON.parse((verifyCalls()[0][1] as { body: string }).body);
        expect(body.code).toBe('123456');
        // Pending → settle → error path (boxes cleared) must NOT re-fire.
        await flush();
        expect(verifyCalls()).toHaveLength(1);
    });

    it('one multi-character autofill event fills AND submits exactly once', async () => {
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Invalid or expired OTP.', 401, 'https://api.test/auth/email/verify-otp'),
        );
        renderPage();
        fireEvent.change(boxes()[0], { target: { value: '482913' } });

        await waitFor(() => {
            expect(verifyCalls()).toHaveLength(1);
        });
        const body = JSON.parse((verifyCalls()[0][1] as { body: string }).body);
        expect(body.code).toBe('482913');
        await flush();
        expect(verifyCalls()).toHaveLength(1);
    });

    it('a wrong code does NOT resubmit until a digit changes', async () => {
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Invalid or expired OTP.', 401, 'https://api.test/auth/email/verify-otp'),
        );
        renderPage();
        fillBoxes(['1', '2', '3', '4', '5', '6']);
        await waitFor(() => {
            expect(screen.getByText(enMessages.errors.otpFailed)).toBeInTheDocument();
        });
        expect(verifyCalls()).toHaveLength(1);

        // Error state settles — no loop, no resubmit of the failed code.
        await flush();
        expect(verifyCalls()).toHaveLength(1);

        // Retyping the IDENTICAL string stays blocked (the user must change
        // a digit — or use the manual Verify button).
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Invalid or expired OTP.', 401, 'https://api.test/auth/email/verify-otp'),
        );
        fillBoxes(['1', '2', '3', '4', '5', '6']);
        await flush();
        expect(verifyCalls()).toHaveLength(1);

        // Changing a digit produces a NEW code → auto-submit arms again.
        fillBoxes(['1', '2', '3', '4', '5', '7']);
        await waitFor(() => {
            expect(verifyCalls()).toHaveLength(2);
        });
    });

    it('offline: no submit; manual tap shows the notice; going online submits the waiting code', async () => {
        onlineState.value = false;
        fetcherMock.mockResolvedValueOnce({ isNewUser: false, token: 'jwt' });
        fetcherMock.mockResolvedValueOnce({ id: 'user-1' });
        renderPage();

        fillBoxes(['1', '2', '3', '4', '5', '6']);
        await flush();
        // Auto-submit attempted nothing doomed — and handleVerify surfaces the
        // localized notice explaining why nothing sent (the designed UX).
        expect(verifyCalls()).toHaveLength(0);
        expect(screen.getByText(enMessages.verify.offlineNotice)).toBeInTheDocument();

        // The manual Verify button remains the fallback: offline tap explains why.
        fireEvent.click(screen.getByRole('button', { name: /verify/i }));
        expect(screen.getByText(enMessages.verify.offlineNotice)).toBeInTheDocument();
        expect(verifyCalls()).toHaveLength(0);

        // Connectivity returns → the completed, never-attempted code submits.
        await act(async () => {
            window.dispatchEvent(new Event('online'));
        });
        await flush();
        expect(verifyCalls()).toHaveLength(1);
    });
});

describe('verify page — failure UX', () => {
    it('clears the boxes and shows otpFailed copy on a 401', async () => {
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Invalid or expired OTP.', 401, 'https://api.test/auth/email/verify-otp'),
        );
        renderPage();
        fillBoxes(['1', '2', '3', '4', '5', '6']);

        await waitFor(() => {
            expect(screen.getByText(enMessages.errors.otpFailed)).toBeInTheDocument();
        });
        expect(boxes().every((i) => i.value === '')).toBe(true);
    });

    it('shows rateLimited copy (not generic) on a 429 verify', async () => {
        fetcherMock.mockRejectedValueOnce(
            new FetchError('Too many attempts.', 429, 'https://api.test/auth/email/verify-otp'),
        );
        renderPage();
        fillBoxes(['1', '2', '3', '4', '5', '6']);

        await waitFor(() => {
            expect(screen.getByText(enMessages.errors.rateLimited)).toBeInTheDocument();
        });
    });

    // The countdown re-arms itself inside an effect, so each advanceTimersByTime
    // fires exactly one tick — burn it tick-by-tick inside act(). Only FIVE
    // digits are entered: a full code would auto-submit and burn the send mock.
    it('clears the boxes when resend fires (old code is dead)', async () => {
        vi.useFakeTimers();
        try {
            fetcherMock.mockResolvedValueOnce({ message: 'ok' });
            renderPage();
            fillBoxes(['9', '9', '9', '9', '9']);

            for (let i = 0; i < 61; i++) {
                await act(async () => {
                    vi.advanceTimersByTime(1000);
                });
            }
            const resend = screen.getByRole('button', { name: /resend/i });
            expect(resend).toBeEnabled();

            await act(async () => {
                fireEvent.click(resend);
            });

            expect(boxes().every((i) => i.value === '')).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('starts the resend countdown at 60s on mount (server cooldown parity)', () => {
        renderPage();
        const resend = screen.getByRole('button', { name: /resend/i });
        expect(resend).toBeDisabled();
        expect(resend.textContent).toContain('60');
    });
});
