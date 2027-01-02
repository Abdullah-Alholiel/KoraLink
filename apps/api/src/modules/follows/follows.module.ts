import { Module } from '@nestjs/common';
import { FollowsService } from './follows.service';
import { FollowsController } from './follows.controller';
import { ActivitiesModule } from '../activities/activities.module';

// P2-537 (run #310): the follow push resolves NotificationsService WITHOUT a
// module import — same indirect-cycle avoidance as WalletModule (see
// wallet.module.ts); AppModule already imports NotificationsModule at root.

@Module({
  imports: [ActivitiesModule],
  controllers: [FollowsController],
  providers: [FollowsService],
  exports: [FollowsService],
})
export class FollowsModule {}
