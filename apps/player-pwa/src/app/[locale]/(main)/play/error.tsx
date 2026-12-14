'use client';

import RouteError from '@/components/layout/RouteError';

// Route-scoped error boundary (P2-472, run #272): play is the app's landing
// feed — a crash there fell to the generic (main) boundary with no scoped
// retry affordance (Reviewer B run-#272 M-2; matrix parity with clubs/wallet/
// my-games).
export default function PlayError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} />;
}
