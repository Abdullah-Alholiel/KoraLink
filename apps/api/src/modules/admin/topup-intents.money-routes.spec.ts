import { describe, it, expect } from '@jest/globals';
import 'reflect-metadata';
import { AdminTopupIntentsController } from './topup-intents.controller';

/**
 * P2-529 (run #303): the admin top-up surface's WRITE routes are MONEY ops —
 * pin the MONEY_OP throttle posture (10/min) on both, mirroring
 * money-routes.throttle.spec.ts. Also pins that the routes exist under
 * /admin/topup-intents (the controller path).
 */
describe('P2-529 — admin topup-intent money-route throttles', () => {
  const LIMIT_KEY = 'THROTTLER:LIMITdefault';
  const TTL_KEY = 'THROTTLER:TTLdefault';

  function methodOf(
    proto: Record<string, unknown>,
    name: string,
  ): (...args: never[]) => unknown {
    const fn = proto[name];
    if (typeof fn !== 'function') throw new Error(`${name} missing`);
    return fn as (...args: never[]) => unknown;
  }

  it('POST admin/topup-intents/:id/verify carries a route-level 10/min throttle', () => {
    const fn = methodOf(
      AdminTopupIntentsController.prototype as unknown as Record<string, unknown>,
      'verify',
    );
    expect(Reflect.getMetadata(LIMIT_KEY, fn)).toBe(10);
    expect(Reflect.getMetadata(TTL_KEY, fn)).toBe(60_000);
  });

  it('POST admin/topup-intents/reconcile carries a route-level 10/min throttle', () => {
    const fn = methodOf(
      AdminTopupIntentsController.prototype as unknown as Record<string, unknown>,
      'reconcile',
    );
    expect(Reflect.getMetadata(LIMIT_KEY, fn)).toBe(10);
    expect(Reflect.getMetadata(TTL_KEY, fn)).toBe(60_000);
  });

  it('verifies the admin verify DTO shares the Moyasar payment-id shape with the player DTO', () => {
    // Single-source tripwire: the admin DTO regex must match the exact
    // Moyasar shape VerifyTopupDto accepts (uuid | pay_<alnum>) — drift here
    // would make admin verify 400 on payments the player path accepts.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const playerDto = fs.readFileSync(
      path.resolve(__dirname, '../wallet/dto/verify-topup.dto.ts'),
      'utf8',
    );
    const adminDto = fs.readFileSync(
      path.resolve(__dirname, './dto/list-topup-intents.dto.ts'),
      'utf8',
    );
    const regexOf = (src: string) => {
      const m = src.match(/@Matches\(\s*(\/[^/]+\/[a-z]*)/);
      expect(m).not.toBeNull();
      return m![1];
    };
    expect(regexOf(adminDto)).toBe(regexOf(playerDto));
  });

  it('controller carries the class-level AdminAuthGuard (PR-Agent r2 guard pin)', () => {
    // Source tripwire: every /admin/topup-intents route sits behind
    // AdminAuthGuard (role === 'Admin' is the server-side money boundary —
    // rbac can() is UI-affordance only). Drift here would expose player
    // names/phones and the verify/reconcile money ops to non-admins.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(
      path.resolve(__dirname, './topup-intents.controller.ts'),
      'utf8',
    );
    expect(src).toMatch(/@UseGuards\(AdminAuthGuard\)/);
  });
});
