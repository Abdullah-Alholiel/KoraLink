import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { PlatformSettingsService } from './platform-settings.service';
import { PLATFORM_MARGIN_SAR } from '../matches/matches.service';

/**
 * Public, non-sensitive platform configuration (policies shown pre-login).
 * Deliberately unguarded: the refund policy is shown on match pages to
 * prospective players. Only whitelisted keys are ever exposed here.
 */
@ApiTags('settings')
@Controller('settings')
export class PublicSettingsController {
  constructor(private readonly settings: PlatformSettingsService) {}

  @Get('public')
  @ApiOperation({ summary: 'Public platform policy settings' })
  @ApiOkResponse({ description: 'Public settings object.' })
  async getPublic() {
    // P2-441 (run #255): the host pre-publish estimates must use the LIVE
    // per-joiner margin, not the bundled constant — expose the same setting
    // the server pricing path reads (matches.service calculatePricePerPlayer).
    // Single source of truth: the default constant is imported from the
    // matches module (a value import only — no DI or module cycle).
    const [refundPolicy, platformMarginSar] = await Promise.all([
      this.settings.getString('refund_policy', ''),
      this.settings.getNumber('platform_margin_sar', PLATFORM_MARGIN_SAR),
    ]);
    return { refund_policy: refundPolicy, platform_margin_sar: platformMarginSar };
  }
}
