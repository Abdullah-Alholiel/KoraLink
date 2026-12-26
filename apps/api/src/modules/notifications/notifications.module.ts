import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { NotificationsScheduler } from './notifications.scheduler';
import { BroadcastsController } from './broadcasts.controller';
import { BroadcastsService } from './broadcasts.service';
import { ActivitiesModule } from '../activities/activities.module';
import { AuditService } from '../admin/audit.service';
import { HeartbeatModule } from '../../common/observability/heartbeat.module';

@Module({
  imports: [ActivitiesModule, HeartbeatModule],
  controllers: [NotificationsController, BroadcastsController],
  providers: [NotificationsService, NotificationsScheduler, BroadcastsService, AuditService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
