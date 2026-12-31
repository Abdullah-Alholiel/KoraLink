import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminAuthGuard } from '../../common/guards/admin-auth.guard';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { parseIntParam } from '../../common/utils/parse-int-param';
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

  /**
   * Admin: per-delivery drill-down for one broadcast (P2-433, run #259).
   * Optional ?status=delivered|failed|skipped filter for the ops view.
   * P2-532 (run #307): ?page + ?perPage pagination (junk params fall back
   * per parseIntParam; perPage clamps to 100 — the walker's EXPORT_PAGE_SIZE).
   * ?sort=stable (r1): immutable ORDER BY user_id — the CSV walker MUST send
   * it; interactive paging uses the default failed-first order.
   */
  @Get('admin/broadcasts/:activityId/deliveries')
  @UseGuards(AdminAuthGuard)
  listDeliveries(
    @Param('activityId') activityId: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
    @Query('sort') sort?: string,
  ) {
    if (status && status !== 'delivered' && status !== 'failed' && status !== 'skipped') {
      throw new BadRequestException('Unknown delivery status filter.');
    }
    const f =
      status === 'delivered' || status === 'failed' || status === 'skipped'
        ? (status as 'delivered' | 'failed' | 'skipped')
        : undefined;
    // P2-473 helper: junk (?page=abc) → defaults, never a SQL 500. perPage
    // clamps to 100 (= EXPORT_PAGE_SIZE the admin CSV walker sends).
    const p = parseIntParam(page, 1);
    const pp = Math.min(100, parseIntParam(perPage, 50));
    const s = sort === 'stable' ? 'stable' : 'default';
    return this.broadcasts.listBroadcastDeliveries(activityId, f, p, pp, s);
  }

  /** Venue owner: history of THEIR broadcasts. */
  @Get('partner/broadcasts')
  @UseGuards(JwtCookieAuthGuard, RolesGuard)
  @Roles('VenueOwner')
  listPartner(@CurrentUser() user: { sub: string }) {
    return this.broadcasts.listBroadcasts(user.sub, 'VenueOwner');
  }
}
