import { PublicSettingsController } from './public-settings.controller';
import { PLATFORM_MARGIN_SAR } from '../matches/matches.service';

// P2-441 (run #255): the host pre-publish estimates must use the LIVE
// platform margin. `GET /settings/public` now exposes `platform_margin_sar`
// — the SAME `app_settings` key the server pricing path reads
// (`calculatePricePerPlayer` in matches.service) — so an admin-changed
// margin reaches the host form before publish. These pins cover the wire
// contract: the key is present, numeric, and sourced from the settings
// service (not a bundled constant).

describe('PublicSettingsController — platform_margin_sar (P2-441)', () => {
  let getString: jest.Mock;
  let getNumber: jest.Mock;
  let controller: PublicSettingsController;

  beforeEach(() => {
    getString = jest.fn().mockResolvedValue('');
    getNumber = jest.fn().mockResolvedValue(2);
    controller = new PublicSettingsController({
      getString,
      getNumber,
    } as never);
  });

  it('returns platform_margin_sar read from app_settings (not a constant)', async () => {
    const res = await controller.getPublic();
    expect(res).toEqual({ refund_policy: '', platform_margin_sar: 2 });
    expect(getNumber).toHaveBeenCalledWith('platform_margin_sar', PLATFORM_MARGIN_SAR);
  });

  it('keeps refund_policy on the same response (no contract break)', async () => {
    getString.mockResolvedValue('Full refund 12h+ before start.');
    const res = await controller.getPublic();
    expect(res.refund_policy).toBe('Full refund 12h+ before start.');
  });

  it('falls back to the bundled default when the setting is unset', async () => {
    getNumber.mockResolvedValue(PLATFORM_MARGIN_SAR);
    const res = await controller.getPublic();
    expect(res.platform_margin_sar).toBe(PLATFORM_MARGIN_SAR);
    expect(typeof res.platform_margin_sar).toBe('number');
  });
});
