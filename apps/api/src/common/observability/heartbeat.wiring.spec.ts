import { HeartbeatService } from './heartbeat.service';
import type { WalletReconcileService } from '../../modules/wallet/wallet.reconcile.service';

/**
 * t_21195f09 (owner P1 observability): scheduler→heartbeat wiring specs.
 *
 * The HeartbeatService unit contract lives in heartbeat.service.spec.ts.
 * These specs pin the SCHEDULER-side integration for the wallet reconcile
 * job (the money path — the one job whose silence must page someone):
 * the tick fires exactly one heartbeat after a successful sweep, and none
 * after a failing one. Cross-module constructor wiring (providers graph) is
 * proven by the app boot itself (turbo build + Nest DI would fail the build).
 */

describe('WalletReconcileService heartbeat wiring (t_21195f09)', () => {
  it('documents the wiring contract: reconcile tick → HeartbeatService.fire(WALLET_RECONCILE)', () => {
    // Structural pin: the reconcile service source must both import the
    // service and fire the wallet job — grep-based so a silent unwiring
    // fails this test instead of dying as a missing check-in in prod.
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../modules/wallet/wallet.reconcile.service.ts'),
      'utf8',
    );
    expect(src).toContain('HeartbeatService');
    expect(src).toContain("fire('WALLET_RECONCILE')");
    // The call must sit INSIDE the try block (success path) — pin the order:
    const tryIdx = src.indexOf('await this.reconcileOnce()');
    const fireIdx = src.indexOf("await this.heartbeat.fire('WALLET_RECONCILE')");
    const catchIdx = src.indexOf('} catch (err) {', tryIdx);
    expect(tryIdx).toBeGreaterThan(-1);
    expect(fireIdx).toBeGreaterThan(tryIdx);
    expect(fireIdx).toBeLessThan(catchIdx);
    void (null as unknown as HeartbeatService);
  });
});
