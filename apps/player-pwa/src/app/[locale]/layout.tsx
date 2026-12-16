import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { INDEXING_ENABLED } from '@/lib/indexing';
import IntlClientProvider from '@/providers/IntlClientProvider';
import QueryProvider from '@/providers/QueryProvider';
import { ObservabilityProvider } from '@/providers/ObservabilityProvider';
import { ConsentBanner } from '@/components/common/ConsentBanner';
import { LocationProvider } from '@/providers/LocationProvider';
import AuthBootstrap from '@/components/auth/AuthBootstrap';
import PushNavHandler from '@/components/layout/PushNavHandler';
import LocaleSync from '@/components/layout/LocaleSync';
import ServiceWorkerUpdater from '@/components/auth/ServiceWorkerUpdater';
import ChunkLoadErrorHandler from '@/components/auth/ChunkLoadErrorHandler';
import InstallPrompt from '@/components/pwa/InstallPrompt';
import InstallLandingGuard from '@/components/pwa/InstallLandingGuard';
import ViewportHeightSync from '@/components/layout/ViewportHeightSync';
import '@/styles/globals.css';

// D-20261207-02 (run #259): self-hosted fonts (next/font/local) — the build
// must never fetch fonts.googleapis.com (two run-#258 CI flakes were exactly
// this fetch; the same fetch inside a Coolify build would block `go v4`).
// Sources: google/fonts OFL masters, subset to latin (Outfit) and
// arabic+latin (Tajawal) with all shaping features kept (init/medi/fina/rlig).
// License: OFL.txt committed alongside.
const outfit = localFont({
  src: '../../fonts/outfit-latin-var.woff2',
  variable: '--font-outfit',
  display: 'swap',
  weight: '300 800', // variable wght axis range
});

const tajawal = localFont({
  src: [
    { path: '../../fonts/tajawal-300.woff2', weight: '300', style: 'normal' },
    { path: '../../fonts/tajawal-400.woff2', weight: '400', style: 'normal' },
    { path: '../../fonts/tajawal-500.woff2', weight: '500', style: 'normal' },
    { path: '../../fonts/tajawal-700.woff2', weight: '700', style: 'normal' },
    { path: '../../fonts/tajawal-800.woff2', weight: '800', style: 'normal' },
  ],
  variable: '--font-tajawal',
  display: 'swap',
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  // P2-29 stretch (run #44): per-locale manifests — /ar installs get
  // Arabic metadata + rtl, /en gets English + ltr. /manifest.json stays
  // as the locale-agnostic fallback (byte-stable for installed clients;
  // browsers that resolve <link rel="manifest"> from metadata get the
  // locale file, and the [locale] layout emits the same tag in raw JSX
  // for iOS Safari, which skips streamed metadata).
  const resolved = await params;
  const locale = resolved?.locale === 'en' ? 'en' : 'ar';
  // D-20261216-02 (run #277): canonical base for og:image etc. — without it
  // the OG image URL resolves relative to the serving origin. PR-Agent r1
  // (PR #387): new URL() THROWS on a malformed env value (e.g. scheme-less),
  // which would 500 every page — parse defensively and fall back.
  const RAW_APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://app.koralink.sa';
  const APP_URL = URL.canParse(RAW_APP_URL)
    ? RAW_APP_URL
    : 'https://app.koralink.sa';
  return {
    metadataBase: new URL(APP_URL),
    title: {
      default: 'KoraLink',
      template: '%s | KoraLink',
    },
    description: locale === 'en'
      ? 'Organise and join football & padel matches near you'
      : 'نظّم وانضم إلى مباريات كرة القدم والبادل القريبة منك',
    manifest: `/manifest.${locale}.json`,
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' },
        { url: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png' },
      ],
      shortcut: '/favicon.ico',
      apple: [
        { url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      ],
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: 'black-translucent',
      title: 'KoraLink',
    },
    formatDetection: {
      telephone: false,
    },
    openGraph: {
      type: 'website',
      siteName: 'KoraLink',
      title: 'KoraLink',
      description: locale === 'en'
      ? 'Organise and join football & padel matches near you'
      : 'نظّم وانضم إلى مباريات كرة القدم والبادل القريبة منك',
      // D-20261216-02 (run #277): shared invite links must render a real
      // link card. One brand card serves both locales (Arabic OG rendering
      // is unreliable across link apps); /og-default.png is 1200×630.
      // PR-Agent r1 (PR #387): alt text IS localized (the card image itself
      // stays single-brand).
      images: [
        {
          url: '/og-default.png',
          width: 1200,
          height: 630,
          alt:
            locale === 'en'
              ? 'KoraLink — organise and join football & padel matches'
              : 'كورا لينك — نظّم وانضم إلى مباريات كرة القدم والبادل',
        },
      ],
    },
    // D-20261216-02 (run #277): page-level noindex while invite-beta —
    // matches robots.ts (crawl directives) via src/lib/indexing.ts.
    robots: INDEXING_ENABLED
      ? { index: true, follow: true }
      : { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  themeColor: '#254132',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
};

const locales = ['ar', 'en'] as const;

export default async function RootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const resolvedParams = await params;
  const locale = (resolvedParams?.locale && locales.includes(resolvedParams.locale as (typeof locales)[number]))
    ? (resolvedParams.locale as (typeof locales)[number])
    : 'ar';

  const messages = (await import(`@/messages/${locale}.json`)).default;
  const isRtl = locale === 'ar';

  return (
    <html
      lang={locale}
      dir={isRtl ? 'rtl' : 'ltr'}
      className={`${outfit.variable} ${tajawal.variable}`}
    >
      <body className="overscroll-none">
        {/* iOS PWA standalone meta tags — rendered directly in the JSX so they
            are present in the initial HTML (the metadata export is streamed for
            this dynamic [locale] layout, which iOS Safari does not read). */}
        {/* Per-locale manifest (run #44, P2-29): matches generateMetadata. */}
        <link rel="manifest" href={`/manifest.${locale}.json`} />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="KoraLink" />
        {/* iOS PWA launch splash screens — without these Apple white-flashes on
            launch. Exact device sizes + media queries (Apple requires both). */}
        <link rel="apple-touch-startup-image" media="(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3)" href="/icons/splash-1290x2796.png" />
        <link rel="apple-touch-startup-image" media="(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3)" href="/icons/splash-1179x2556.png" />
        <link rel="apple-touch-startup-image" media="(device-width: 428px) and (device-height: 926px) and (-webkit-device-pixel-ratio: 3)" href="/icons/splash-1284x2778.png" />
        <link rel="apple-touch-startup-image" media="(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3)" href="/icons/splash-1170x2532.png" />
        <link rel="apple-touch-startup-image" media="(device-width: 414px) and (device-height: 896px) and (-webkit-device-pixel-ratio: 2)" href="/icons/splash-828x1792.png" />
        {/* F1 (launch lane, run #212): Cloudflare Turnstile loader — DEFERRED
            and harmless when unused: the login/verify screens mount the widget
            only when the API's /health advertises turnstile.enabled=true, and
            this script only DEFINES window.turnstile (zero render cost on
            every other screen). `?onloadTurnstileCallback=` is not used — the
            component polls for window.turnstile instead (no global callback
            contract to race with Next's script loader). */}
        <script
            src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
            defer
        />
        <QueryProvider>
          <ObservabilityProvider>
            <IntlClientProvider locale={locale} messages={messages}>
              <LocationProvider>
                <AuthBootstrap />
                <PushNavHandler />
                <LocaleSync locale={locale} />
                <ViewportHeightSync />
                <ServiceWorkerUpdater />
                <ChunkLoadErrorHandler />
                <InstallLandingGuard>
                  <InstallPrompt />
                  <div className="app-shell">{children}</div>
                </InstallLandingGuard>
                {/* t_21195f09 (PDPL): analytics consent — mounts before the
                    provider tree closes so it floats above everything; itself
                    no-op when analytics are unconfigured (launch state). */}
                <ConsentBanner />
              </LocationProvider>
            </IntlClientProvider>
          </ObservabilityProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
