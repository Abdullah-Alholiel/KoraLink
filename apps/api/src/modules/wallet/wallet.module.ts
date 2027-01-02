import { Module } from '@nestjs/common';
import { WalletService } from './wallet.service';
import { WalletTopupService } from './wallet.topup.service';
import { WalletReceiptService } from './wallet.receipt.service';
import { WalletReconcileService } from './wallet.reconcile.service';
import { WalletController } from './wallet.controller';
import { WalletWebhookController } from './wallet.webhook.controller';
import { HeartbeatModule } from '../../common/observability/heartbeat.module';

// P1-81 (run #310): the credit voice resolves NotificationsService WITHOUT a
// module import — WalletModule -> NotificationsModule closed an INDIRECT
// cycle (Notifications -> Gateway -> Conversations -> Wallet) that crashed
// Nest boot on the deploy (module undefined at index [0]). AppModule already
// imports NotificationsModule at the root (via AdminModule), so the instance
// exists; the service injects it with forwardRef (activities.service.ts
// precedent for RealtimeService/MailerService).

@Module({
  imports: [HeartbeatModule],
  controllers: [WalletController, WalletWebhookController],
  providers: [WalletService, WalletTopupService, WalletReceiptService, WalletReconcileService],
  exports: [WalletService, WalletTopupService, WalletReconcileService],
})
export class WalletModule {}
