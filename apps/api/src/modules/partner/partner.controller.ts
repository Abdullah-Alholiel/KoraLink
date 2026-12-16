import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PartnerService } from './partner.service';
import { CreatePitchDto } from './dto/create-pitch.dto';
import { UpdatePitchDto } from './dto/update-pitch.dto';
import { SubmitVerificationDto } from './dto/submit-verification.dto';
import { CreateVenueDto } from './dto/create-venue.dto';
import { BlackoutSlotsDto, CreateSlotDto, GenerateSlotsDto, SlotWindowQueryDto, UpdateVenuePartnerDto } from './dto/slots.dto';
import { GetPartnerMatchesDto } from './dto/get-partner-matches.dto';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe';

@Controller('partner')
@UseGuards(JwtCookieAuthGuard, RolesGuard)
// VenueOwner ONLY (admin-ux-overhaul, Abdullah 2026-08-31): the partner
// portal is the venue owner's surface. Admins manage venues/pitches through
// the HQ tabs (/venues, /pitches) and the /admin/* API — the old
// "admins may also inspect the partner portal" allowance let admins into
// views with different semantics (owner-scoped mutations) and has been
// removed at BOTH layers: the admin sidebar no longer shows partner tabs,
// and this guard now 403s an admin token outright.
@Roles('VenueOwner')
export class PartnerController {
  constructor(private readonly partner: PartnerService) {}

  @Get('dashboard')
  dashboard(@CurrentUser() user: { sub: string; role: string }) {
    return this.partner.getDashboard(user.sub, user.role);
  }

  @Get('venues')
  venues(@CurrentUser() user: { sub: string; role: string }) {
    return this.partner.getVenues(user.sub, user.role);
  }

  @Post('venues')
  createVenue(@CurrentUser() user: { sub: string }, @Body() dto: CreateVenueDto) {
    return this.partner.createVenue(user.sub, dto);
  }

  @Patch('venues/:id')
  updateVenue(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateVenuePartnerDto,
  ) {
    return this.partner.updateVenue(user.sub, user.role, id, dto);
  }

  // ── Slot management (owner of the pitch only — the class-level
  //    @Roles('VenueOwner') 403s Admin here; the old "Admin bypasses"
  //    note predates the hardening) ────────────────

  @Get('pitches/:id/slots')
  listSlots(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Query() window: SlotWindowQueryDto,
  ) {
    return this.partner.listSlots(user.sub, user.role, id, window.from, window.to);
  }

  @Post('pitches/:id/slots/generate')
  generateSlots(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: GenerateSlotsDto,
  ) {
    return this.partner.generateSlots(user.sub, user.role, id, dto);
  }

  @Post('pitches/:id/slots')
  createSlot(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CreateSlotDto,
  ) {
    return this.partner.createSlot(user.sub, user.role, id, dto);
  }

  @Delete('slots/:slotId')
  deleteSlot(
    @CurrentUser() user: { sub: string; role: string },
    @Param('slotId', UuidParamPipe) slotId: string,
  ) {
    return this.partner.deleteSlot(user.sub, user.role, slotId);
  }

  /**
   * P2-246 (run #161): bulk slot blackout — delete every FREE slot of the
   * pitch in the inclusive [from, to] range (maintenance closures). Booked
   * slots are never touched; the response reports both counts.
   */
  @Post('pitches/:id/slots/blackout')
  blackoutSlots(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: BlackoutSlotsDto,
  ) {
    return this.partner.blackoutSlots(user.sub, user.role, id, dto);
  }

  @Get('pitches')
  pitches(@CurrentUser() user: { sub: string; role: string }) {
    return this.partner.getPitches(user.sub, user.role);
  }

  @Post('pitches')
  createPitch(@CurrentUser() user: { sub: string }, @Body() dto: CreatePitchDto) {
    return this.partner.createPitch(user.sub, dto);
  }

  @Patch('pitches/:id')
  updatePitch(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdatePitchDto,
  ) {
    return this.partner.updatePitch(user.sub, user.role, id, dto);
  }

  @Delete('pitches/:id')
  deletePitch(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
  ) {
    return this.partner.deletePitch(user.sub, user.role, id);
  }

  @Get('earnings')
  earnings(@CurrentUser() user: { sub: string; role: string }) {
    return this.partner.getEarnings(user.sub, user.role);
  }

  /**
   * P2-3 (run #138): partner-initiated payout REQUEST — creates pending
   * settlements for unsettled completed-booking revenue. Moves NO money;
   * HQ still pays via the existing settlement flow (owner decision ledger:
   * P0-2 untouched). Route is VenueOwner-only via the class @Roles guard.
   */
  @Post('payout-requests')
  requestPayout(@CurrentUser() user: { sub: string; role: string }) {
    return this.partner.requestPayout(user.sub, user.role);
  }

  @Get('verification')
  getVerification(@CurrentUser() user: { sub: string }) {
    return this.partner.getVerification(user.sub);
  }

  // ── Match / roster visibility (P1-26) ─────────────────────────────────────

  @Get('matches')
  matches(
    @CurrentUser() user: { sub: string; role: string },
    @Query() q: GetPartnerMatchesDto,
  ) {
    return this.partner.getPartnerMatches(user.sub, user.role, {
      scope: q.scope ?? 'today',
      status: q.status,
      venueId: q.venueId,
      pitchId: q.pitchId,
      sortBy: q.sortBy,
      dir: q.dir,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    });
  }

  @Get('matches/:id')
  matchDetail(
    @CurrentUser() user: { sub: string; role: string },
    @Param('id', UuidParamPipe) id: string,
  ) {
    return this.partner.getPartnerMatch(user.sub, user.role, id);
  }

  @Put('verification')
  submitVerification(
    @CurrentUser() user: { sub: string },
    @Body() dto: SubmitVerificationDto,
  ) {
    return this.partner.submitVerification(user.sub, dto);
  }
}
