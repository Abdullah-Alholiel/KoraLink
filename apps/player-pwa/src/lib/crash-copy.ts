import { SUPPORT_EMAIL } from '@/lib/support-contact';
import {
    readPersistedLocale,
    type AppLocale,
} from '@/lib/locale-routing';

/**
 * Crash-screen copy for global-error.tsx.
 *
 * global-error replaces the ENTIRE root (including <html>/<body>), so next-intl
 * and the [locale] layout are unavailable there — copy comes from this static
 * map instead of t(). The map MUST stay string-identical to the messages
 * `errors.crash*` keys (pinned by test/global-error.test.tsx) so the parity
 * walk governs these strings too.
 */
export type CrashCopy = {
    heading: string;
    body: string;
    /** What-next sentence; {email} is replaced with SUPPORT_EMAIL at resolve time. */
    whatNext: string;
    retry: string;
    lang: AppLocale;
    dir: 'rtl' | 'ltr';
};

const CRASH_COPY: Record<AppLocale, Omit<CrashCopy, 'lang' | 'dir'>> = {
    ar: {
        heading: 'حدث خطأ ما',
        body: 'حدث خطأ غير متوقع، وقد تم إبلاغ فريقنا.',
        whatNext:
            'أرسل هذه الرموز إلى {email} — تساعدنا على الوصول إلى تقريرك وإصلاح سبب المشكلة.',
        retry: 'حاول مجدداً',
    },
    en: {
        heading: 'Something went wrong',
        body: 'An unexpected error occurred, and our team has been notified.',
        whatNext:
            'Send this code to {email} — it helps us find your report and fix what broke.',
        retry: 'Try again',
    },
};

/**
 * Crash-time locale: the URL prefix is the user's strongest intent, then the
 * persisted choice (NEXT_LOCALE cookie → localStorage mirror → 'ar' default).
 * Never throws — a crash screen must not crash.
 */
export const crashLocale = (): AppLocale => {
    if (typeof window === 'undefined') return 'ar';
    const seg = window.location.pathname.split('/')[1];
    if (seg === 'en' || seg === 'ar') return seg;
    return readPersistedLocale();
};

export const resolveCrashCopy = (): CrashCopy => {
    const locale = crashLocale();
    const base = CRASH_COPY[locale];
    return {
        ...base,
        whatNext: base.whatNext.replaceAll('{email}', SUPPORT_EMAIL),
        lang: locale,
        dir: locale === 'ar' ? 'rtl' : 'ltr',
    };
};
