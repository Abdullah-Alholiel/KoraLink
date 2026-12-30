import { Module, OnModuleInit, Logger } from '@nestjs/common';
import { MatchesController } from './matches.controller';
import { MatchesService } from './matches.service';
import { MatchesScheduler } from './matches.scheduler';
import { MatchWaitlistController } from './waitlist.controller';
import { MatchWaitlistService } from './waitlist.service';
import { WalletModule } from '../wallet/wallet.module';
import { GatewayModule } from '../gateway/gateway.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ActivitiesModule } from '../activities/activities.module';
import { MailerModule } from '../mailer/mailer.module';
import { HeartbeatModule } from '../../common/observability/heartbeat.module';

@Module({
  imports: [WalletModule, GatewayModule, NotificationsModule, ActivitiesModule, MailerModule, HeartbeatModule],
  controllers: [MatchesController, MatchWaitlistController],
  providers: [MatchesService, MatchesScheduler, MatchWaitlistService],
  exports: [MatchesService],
})
export class MatchesModule implements OnModuleInit {
  private readonly logger = new Logger(MatchesModule.name);

  constructor(private readonly matchesService: MatchesService) {}

  async onModuleInit() {
    try {
      const { completed, cancelled } =
        await this.matchesService.autoCompletePastMatches();
      if (completed > 0) {
        this.logger.log(`Auto-completed ${completed} past matches → Completed`);
      }
      if (cancelled > 0) {
        this.logger.log(
          `Overdue underfill net cancelled ${cancelled} past match(es) → Cancelled`,
        );
      }
    } catch (err) {
      // Transient DB connection resets (e.g. ECONNRESET during a deploy/restart)
      // must not fail boot or surface as an unhandled rejection (Sentry noise).
      // The 5-min scheduler tick retries; log and continue booting.
      this.logger.error(
        `autoCompletePastMatches at init failed (will retry via scheduler): ${
          (err as Error).message
        }`,
      );
    }
  }
}
