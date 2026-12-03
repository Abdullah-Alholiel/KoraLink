import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminAuthGuard } from '../../common/guards/admin-auth.guard';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { BroadcastsService } from './broadcasts.service';
import { AdminBroadcastDto, PartnerBroadcastDto } from './dto/broadcast.dto';

/**
 * P1-45 (run #249): ops broadcast composer routes. Two guard chains on ONE
 * controller class — the per-method guards make the scopes disjoint:
 * /admin/broadcasts is Admin-only; /partner/broadcasts is VenueOwner-only
 * (scope enforcement to the caller's OWN venues lives in the service).
 *
 * Rate limit (moderation guardrail, D-20261202-01): 5 sends/hour enforced
 * PER SENDER in the service (redis counter `broadcast:rate:<sub>` — the
 * @Throttle decorator below is only a coarse IP-level backstop: the global
 * ThrottlerGuard keys on IP, which is useless behind shared NAT). History
 * reads share the default throttle (60/min global).
 */
@Controller()
export class BroadcastsController {
  constructor(private readonly broadcasts: BroadcastsService) {}

  /** Admin: broadcast to every opted-in user (5/hour). */
  @Post('admin/broadcasts')
  @UseGuards(AdminAuthGuard)
  @Throttle({ default: { ttl: 3_600_000, limit: 5 } })
  sendAdmin(
    @CurrentUser() user: { sub: string },
    @Body() dto: AdminBroadcastDto,
  ) {
    return this.broadcasts.sendAdminBroadcast(user.sub, dto);
  }

  /** Venue owner: broadcast to their own venue roster (5/hour). */
  @Post('partner/broadcasts')
  @UseGuards(JwtCookieAuthGuard, RolesGuard)
  @Roles('VenueOwner')
  @Throttle({ default: { ttl: 3_600_000, limit: 5 } })
  sendPartner(
    @CurrentUser() user: { sub: string },
    @Body() dto: PartnerBroadcastDto,
  ) {
    return this.broadcasts.sendPartnerBroadcast(user.sub, dto);
  }

  /** Admin: history of ALL broadcasts. */
  @Get('admin/broadcasts')
  @UseGuards(AdminAuthGuard)
  listAdmin(@CurrentUser() user: { sub: string }) {
    return this.broadcasts.listBroadcasts(user.sub, 'Admin');
  }

  /** Venue owner: history of THEIR broadcasts. */
  @Get('partner/broadcasts')
  @UseGuards(JwtCookieAuthGuard, RolesGuard)
  @Roles('VenueOwner')
  listPartner(@CurrentUser() user: { sub: string }) {
    return this.broadcasts.listBroadcasts(user.sub, 'VenueOwner');
  }
}
