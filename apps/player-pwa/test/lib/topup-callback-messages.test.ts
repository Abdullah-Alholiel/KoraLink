import { describe, expect, it } from 'vitest';

import { topupCallbackMessageKey, isTerminalTopupDecline } from '@/lib/topup-callback-messages';

/** Fake fetcher-shaped errors (FetchError carries the API body message). */
function errWithMessage(message: string): { name: string; message: string; status: number } {
  return { name: 'FetchError', message, status: 409 };
}

describe('topupCallbackMessageKey — P2-276 (run #175) + t_eadbc741 (D2)', () => {
  it('amount_mismatch maps to the charged copy (money LEFT the account)', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage(
          'amount_mismatch: payment 5000 halalas != intent 2000 halalas — no money was credited',
        ),
      ),
    ).toBe('wallet.topup.callbackChargedDeclined');
  });

  it('currency_mismatch maps to the charged copy too', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage('currency_mismatch: payment currency is not SAR'),
      ),
    ).toBe('wallet.topup.callbackChargedDeclined');
  });

  it('payment_not_paid maps to the CHECKING copy (t_eadbc741: may still land via reconcile — never a bank-refund claim)', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage(
          'payment_not_paid: the payment is not completed yet — no money was credited',
        ),
      ),
    ).toBe('wallet.topup.checking');
  });

  it('payment_failed_terminal maps to the DECLINED copy (t_eadbc741: nothing was taken, try another card)', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage(
          'payment_failed_terminal: the payment failed at the payment provider — no money was credited, no money was taken',
        ),
      ),
    ).toBe('wallet.topup.declined');
  });

  it('payment_intent_mismatch maps to the safe not-charged copy', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage(
          'payment_intent_mismatch: this payment was not created for this top-up intent — no money was credited',
        ),
      ),
    ).toBe('wallet.topup.notPaid');
  });

  it('unknown errors fall back to the still-checking copy (t_eadbc741: never a bank-refund claim)', () => {
    expect(topupCallbackMessageKey(errWithMessage('Internal server error'))).toBe(
      'wallet.topup.callbackRetry',
    );
    expect(topupCallbackMessageKey(new Error('network down'))).toBe(
      'wallet.topup.callbackRetry',
    );
    expect(topupCallbackMessageKey(undefined)).toBe('wallet.topup.callbackRetry');
  });

  it('a message merely CONTAINING a prefix does not match (prefix-only contract)', () => {
    expect(
      topupCallbackMessageKey(
        errWithMessage('wrapped error about amount_mismatch somewhere later'),
      ),
    ).toBe('wallet.topup.callbackRetry');
  });
});

describe('topupCallbackMessageKey — code-first (P2-379) + t_eadbc741 mappings', () => {
  it.each([
    ['amount_mismatch', 'wallet.topup.callbackChargedDeclined'],
    ['currency_mismatch', 'wallet.topup.callbackChargedDeclined'],
    ['payment_intent_mismatch', 'wallet.topup.notPaid'],
    ['payment_not_paid', 'wallet.topup.checking'],
    ['payment_failed_terminal', 'wallet.topup.declined'],
  ])('classifies code=%s → %s', (code, expected) => {
    const err = Object.assign(new Error('untranslated backend text'), { code });
    expect(topupCallbackMessageKey(err)).toBe(expected);
  });

  it('prefers code over a foreign message (copy edits cannot break classification)', () => {
    const err = Object.assign(new Error('totally reworded message'), { code: 'amount_mismatch' });
    expect(topupCallbackMessageKey(err)).toBe('wallet.topup.callbackChargedDeclined');
  });

  it('falls back to the message prefix when code is absent (deploy-skew: old API, new bundle)', () => {
    expect(topupCallbackMessageKey(new Error('amount_mismatch: payment 1 != intent 2'))).toBe(
      'wallet.topup.callbackChargedDeclined',
    );
    expect(topupCallbackMessageKey(new Error('payment_not_paid: not completed'))).toBe(
      'wallet.topup.checking',
    );
    expect(topupCallbackMessageKey(new Error('payment_failed_terminal: failed at provider'))).toBe(
      'wallet.topup.declined',
    );
  });
});

describe('isTerminalTopupDecline — t_eadbc741 (D3 dead-retry gate)', () => {
  it('true for the payment_failed_terminal code (FetchError.code field)', () => {
    const err = Object.assign(new Error('x'), { code: 'payment_failed_terminal' });
    expect(isTerminalTopupDecline(err)).toBe(true);
  });

  it('true via the legacy message prefix (deploy skew)', () => {
    expect(
      isTerminalTopupDecline(
        errWithMessage('payment_failed_terminal: the payment failed at the payment provider'),
      ),
    ).toBe(true);
  });

  it('false for in-flight / mismatch / unknown failures (retry stays offered where sensible)', () => {
    expect(
      isTerminalTopupDecline(
        Object.assign(new Error('x'), { code: 'payment_not_paid' }),
      ),
    ).toBe(false);
    expect(
      isTerminalTopupDecline(
        Object.assign(new Error('x'), { code: 'amount_mismatch' }),
      ),
    ).toBe(false);
    expect(isTerminalTopupDecline(errWithMessage('Internal server error'))).toBe(false);
    expect(isTerminalTopupDecline(undefined)).toBe(false);
  });

  it('a message merely CONTAINING the prefix does not match (prefix-only contract)', () => {
    expect(
      isTerminalTopupDecline(errWithMessage('wrapped payment_failed_terminal later')),
    ).toBe(false);
  });
});
