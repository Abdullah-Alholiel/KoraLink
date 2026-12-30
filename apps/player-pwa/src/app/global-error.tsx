'use client';

import { useEffect, useState } from 'react';
import { captureError } from '@/providers/ObservabilityProvider';
import { resolveCrashCopy } from '@/lib/crash-copy';

// global-error.tsx replaces the ENTIRE root (including <html>/<body>), so
// next-intl and the [locale] layout are unavailable — copy is resolved from
// the crash-time locale instead of t() (P2-490). Arabic stays the default.
export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const copy = resolveCrashCopy();
    const digest = error.digest;
    const [retryPending, setRetryPending] = useState(false);

    useEffect(() => {
        try {
            captureError(error, { scope: 'global-error' });
        } catch {
            // Never break the error UI if the reporter itself fails.
        }
        // A re-crash after retry means the retry FINISHED (it failed again) —
        // clear the pending flag so the button is re-enabled truthfully
        // (PR-Agent r1 on PR #408: stuck aria-busy on deterministic crashes).
        setRetryPending(false);
    }, [error]);

    return (
        <html lang={copy.lang} dir={copy.dir}>
            <body>
                <div
                    role="alert"
                    className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-brand-bg p-8 text-center"
                >
                    <h1 className="text-2xl font-bold text-brand-red">
                        {copy.heading}
                    </h1>
                    <p className="text-sm text-brand-gray">{copy.body}</p>
                    {digest ? (
                        <>
                            <code className="rounded-md bg-brand-border/40 px-3 py-1 text-sm">
                                {digest}
                            </code>
                            <p className="max-w-sm text-xs text-brand-gray">
                                {copy.whatNext}
                            </p>
                        </>
                    ) : null}
                    <button
                        type="button"
                        aria-busy={retryPending}
                        onClick={() => {
                            setRetryPending(true);
                            reset();
                        }}
                        className="rounded-lg bg-brand-green px-6 py-2 text-white"
                    >
                        {copy.retry}
                    </button>
                </div>
            </body>
        </html>
    );
}
