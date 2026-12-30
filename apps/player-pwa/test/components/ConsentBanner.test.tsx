import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';

const state = vi.hoisted(() => ({
  key: 'phc_test_key',
}));

vi.mock('@/env.mjs', () => ({
  env: {
    get NEXT_PUBLIC_POSTHOG_KEY() {
      return state.key;
    },
    NEXT_PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com',
  },
}));

import { ConsentBanner } from '@/components/common/ConsentBanner';
import { ANALYTICS_CONSENT_KEY, ANALYTICS_CONSENT_EVENT } from '@/providers/ObservabilityProvider';

function renderBanner(locale: 'en' | 'ar') {
  const messages = locale === 'ar' ? arMessages : enMessages;
  return render(
    <NextIntlClientProvider messages={messages} locale={locale}>
      <ConsentBanner />
    </NextIntlClientProvider>,
  );
}

/**
 * t_21195f09 (PDPL consent): banner contract.
 * - hidden until mount proves no decision is owed (hydration-safe default);
 * - shows with no stored decision (analytics configured);
 * - never shows when analytics are unconfigured (launch state);
 * - accept → 'granted' persisted + consent event dispatched;
 * - decline → 'denied' persisted + NO event (no init possible);
 * - decision persisted → banner never shows again;
 * - both locales render the localized strings (EN + AR parity).
 */
describe('ConsentBanner (t_21195f09)', () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    state.key = 'phc_test_key';
  });

  it('renders nothing on first paint (hydration-safe initial state)', () => {
    // RTL's render() wraps in act() → the mount effect runs synchronously,
    // so the post-mount state (banner visible) is what's in the container.
    // The hydration-parity property lives in the initial useState(false) —
    // pinned structurally on the source (grep-pin), not through RTL's
    // act-merged render.
    const src = readFileSync(
      resolve(__dirname, '../../src/components/common/ConsentBanner.tsx'),
      'utf8',
    );
    expect(src).toContain('useState(false)');
  });

  it('appears after mount when no decision is stored', async () => {
    renderBanner('en');
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();
    expect(screen.getByTestId('consent-accept')).toBeInTheDocument();
    expect(screen.getByTestId('consent-decline')).toBeInTheDocument();
  });

  it('never appears when analytics are unconfigured (empty key = launch state)', async () => {
    state.key = '';
    renderBanner('en');
    // Give the mount effect a tick; the banner must stay hidden.
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId('consent-banner')).toBeNull();
  });

  it('accept writes granted + dispatches the consent event', async () => {
    const events: string[] = [];
    window.addEventListener(ANALYTICS_CONSENT_EVENT, () => events.push('consent'));
    renderBanner('en');
    fireEvent.click(await screen.findByTestId('consent-accept'));
    expect(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('granted');
    expect(events).toEqual(['consent']);
    expect(screen.queryByTestId('consent-banner')).toBeNull();
  });

  it('decline writes denied and dispatches NOTHING (no init path)', async () => {
    const events: string[] = [];
    window.addEventListener(ANALYTICS_CONSENT_EVENT, () => events.push('consent'));
    renderBanner('en');
    fireEvent.click(await screen.findByTestId('consent-decline'));
    expect(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('denied');
    expect(events).toEqual([]);
    expect(screen.queryByTestId('consent-banner')).toBeNull();
  });

  it('a stored decision keeps the banner away (mount re-check)', async () => {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, 'denied');
    renderBanner('en');
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId('consent-banner')).toBeNull();
  });

  it('renders the AR locale strings (RTL parity)', async () => {
    renderBanner('ar');
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();
    // The AR title from messages/ar.json (consent.title).
    expect(screen.getByText('ساعدنا في تحسين كورا لينك؟')).toBeInTheDocument();
    expect(screen.getByText('الموافقة')).toBeInTheDocument();
    expect(screen.getByText('لا شكراً')).toBeInTheDocument();
  });

  it('renders the EN locale strings', async () => {
    renderBanner('en');
    expect(await screen.findByText('Help us improve KoraLink?')).toBeInTheDocument();
    expect(screen.getByText('Allow')).toBeInTheDocument();
    expect(screen.getByText('No thanks')).toBeInTheDocument();
  });
});
