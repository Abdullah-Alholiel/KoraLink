import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AdminAuthGuard } from '../../common/guards/admin-auth.guard';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe';
import { ListTopupIntentsDto, AdminVerifyTopupDto } from './dto/list-topup-intents.dto';
import { AdminTopupIntentsService } from './topup-intents.service';

/**
 * P2-529 (run #303): admin wallet top-up/reconciliation surface.
 * Reads are admin-guarded list/detail; writes are MONEY ops (10/min throttle,
 * MONEY_OP posture per money-routes.throttle.spec.ts) that delegate to the
 * existing guarded wallet writers — no new credit path.
 */
@Controller('admin/topup-intents')
@UseGuards(AdminAuthGuard)
export class AdminTopupIntentsController {
  constructor(private readonly topupIntents: AdminTopupIntentsService) {}

  @Get()
  list(@Query() dto: ListTopupIntentsDto) {
    return this.topupIntents.list(dto);
  }

  @Get(':id')
  findOne(@Param('id', UuidParamPipe) id: string) {
    return this.topupIntents.findOne(id);
  }

  // Money op — MONEY_OP throttle posture (10/min), matching settlements
  // pay/generate and transaction refund.
  @Post(':id/verify')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  verify(
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: AdminVerifyTopupDto,
    @Req() req: Request,
  ) {
    const adminId = (req as unknown as { user: { sub: string } }).user.sub;
    return this.topupIntents.verify(id, adminId, dto, req.ip ?? null);
  }

  // Money op — same posture.
  @Post('reconcile')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  reconcile(@Req() req: Request) {
    const adminId = (req as unknown as { user: { sub: string } }).user.sub;
    return this.topupIntents.reconcile(adminId, req.ip ?? null);
  }
}
