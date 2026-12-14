'use client';

import { useTranslations } from 'next-intl';

// Route skeleton (P2-472): the personal-info page is a header bar + stacked
// form-field rows — mirror that shape so first paint matches the loaded page.
export default function PersonalInfoLoading() {
  const t = useTranslations('common');
  return (
    <div role="status" aria-label={t('loading')} className="animate-pulse pt-4">
      <div className="sticky top-0 z-40 flex items-center bg-white px-4 pt-[var(--top-safe-inset)] pb-2 shadow-[0_4px_14px_rgba(0,0,0,0.07)] border-b border-gray-100">
        <div className="h-10 w-10 rounded-full bg-gray-200" />
        <div className="absolute start-1/2 -translate-x-1/2 rtl:translate-x-1/2 h-4 w-24 rounded bg-gray-200" />
        <div className="absolute end-4 h-4 w-10 rounded bg-gray-100" />
      </div>
      <div className="mx-4 mt-4 space-y-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-2xl bg-white p-4 shadow-card">
            <div className="h-3 w-1/3 rounded bg-gray-200" />
            <div className="mt-3 h-10 w-full rounded-xl bg-gray-100" />
          </div>
        ))}
        <div className="h-11 w-full rounded-full bg-gray-200" />
      </div>
    </div>
  );
}
