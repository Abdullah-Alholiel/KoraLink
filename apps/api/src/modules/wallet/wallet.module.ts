import { Module } from '@nestjs/common';
import { WalletService } from './wallet.service';
import { WalletTopupService } from './wallet.topup.service';
import { WalletReceiptService } from './wallet.receipt.service';
import { WalletReconcileService } from './wallet.reconcile.service';
import { WalletController } from './wallet.controller';
import { WalletWebhookController } from './wallet.webhook.controller';
import { HeartbeatModule } from '../../common/observability/heartbeat.module';
// P1-81 (run #310): the credit voice — NotificationsModule exports
// NotificationsService and imports only Activities + Heartbeat (no cycle).
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [HeartbeatModule, NotificationsModule],
  controllers: [WalletController, WalletWebhookController],
  providers: [WalletService, WalletTopupService, WalletReceiptService, WalletReconcileService],
  exports: [WalletService, WalletTopupService, WalletReconcileService],
})
export class WalletModule {}
