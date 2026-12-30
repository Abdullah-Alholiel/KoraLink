'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import InstallLanding from '@/components/pwa/InstallLanding';
import { isLegalPagePathname } from '@/lib/public-routes';

/**
 * Shots.so-style install-flow guard (Gate 3 §2).
 *
 * Mounted in [locale]/layout.tsx around {children}. Three states:
 *  - `checking`: renders the app shell immediately (first paint IS the app —
 *    no branded flash; the manifest background_color handles boot splash).
 *  - `landing`: <InstallLanding/> renders as a FULL-VIEWPORT overlay
 *    (fixed inset-0 z-[80]) OVER the shell. Children stay mounted — the
 *    provider stack lives in this tree and must survive the post-install
 *    handoff (unmount only, no reload).
 *  - `app`: children only (standalone users, 30d-dismissed visitors).
 *
 * t_8040555a: the legal/contact pages (terms, privacy, contact — the login
 * screen's consent links) NEVER get the overlay: the done-when is a
 * zero-interaction read of the legal text at 390x844, and a fresh visitor is
 * by definition not standalone and not dismissed, so without this exemption
 * InstallLanding covered the text on every cold visit. The auth trio keeps
 * its existing funnel behavior.
 */
export default function InstallLandingGuard({ children }: { children: ReactNode }) {
    const { shouldShowLanding } = usePwaInstall();
    const pathname = usePathname();
    const [checked, setChecked] = useState(false);

    // One effect tick: the guard has no visual of its own until gates resolve.
    // The shell is the first paint in every state.
    useEffect(() => {
        setChecked(true);
    }, []);

    if (!checked) {
        return <div aria-busy="true">{children}</div>;
    }

    // Public legal page → plain shell (per-render read: navigating in-app
    // from a legal page back into the app restores the install flow). The
    // auth trio keeps its existing overlay behavior.
    if (isLegalPagePathname(pathname)) {
        return <>{children}</>;
    }

    if (shouldShowLanding) {
        return (
            <>
                {children}
                <InstallLanding />
            </>
        );
    }

    return <>{children}</>;
}
