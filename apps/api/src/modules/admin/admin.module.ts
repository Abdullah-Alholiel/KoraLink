import { Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { MetricsService } from './metrics.service';
import { MetricsController } from './metrics.controller';
import { AdminUsersService } from './users.service';
import { AdminUsersController } from './users.controller';
import { AdminVenuesService } from './venues.service';
import { AdminVenuesController } from './venues.controller';
import { AdminDisputesService } from './disputes.service';
import { DisputesScheduler } from './disputes.scheduler';
import { AdminDisputesController } from './disputes.controller';
import { AdminReportsService } from './reports.service';
import { AdminReportsController } from './reports.controller';
import { AdminTransactionsService } from './transactions.service';
import { AdminTransactionsController } from './transactions.controller';
import { AdminSettlementsService } from './settlements.service';
import { AdminSettlementsController } from './settlements.controller';
import { AdminSettingsService } from './settings.service';
import { AdminSettingsController } from './settings.controller';
import { AdminAuditController } from './audit.controller';
import { AdminAuditListService } from './audit-list.service';
import { AdminMatchesService } from './matches.service';
import { AdminMatchesController } from './matches.controller';
import { AdminPitchesService } from './pitches.service';
import { AdminPitchesController, AdminSlotsController } from './pitches.controller';
import { AdminReviewsService } from './reviews.service';
import { AdminReviewsController } from './reviews.controller';
import { MatchesModule } from '../matches/matches.module';
import { PartnerModule } from '../partner/partner.module';
import { GatewayModule } from '../gateway/gateway.module';
import { ActivitiesModule } from '../activities/activities.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletModule } from '../wallet/wallet.module';
import { AdminTopupIntentsController } from './topup-intents.controller';
import { AdminTopupIntentsService } from './topup-intents.service';

@Module({
  imports: [MatchesModule, PartnerModule, GatewayModule, ActivitiesModule, NotificationsModule, WalletModule],
  controllers: [
    MetricsController,
    AdminUsersController,
    AdminVenuesController,
    AdminDisputesController,
    AdminReportsController,
    AdminTransactionsController,
    AdminSettlementsController,
    AdminSettingsController,
    AdminAuditController,
    AdminMatchesController,
    AdminPitchesController,
    AdminSlotsController,
    AdminReviewsController,
    AdminTopupIntentsController,
  ],
  providers: [
    AuditService,
    MetricsService,
    AdminUsersService,
    AdminVenuesService,
    AdminDisputesService,
    DisputesScheduler,
    AdminReportsService,
    AdminTransactionsService,
    AdminSettlementsService,
    AdminSettingsService,
    AdminMatchesService,
    AdminPitchesService,
    AdminReviewsService,
    AdminAuditListService,
    AdminTopupIntentsService,
  ],
  exports: [AuditService],
})
export class AdminModule {}
