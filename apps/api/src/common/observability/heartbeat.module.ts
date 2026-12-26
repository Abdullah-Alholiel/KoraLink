import { Module } from '@nestjs/common';
import { HeartbeatService } from './heartbeat.service';

/**
 * t_21195f09 (owner P1 observability): job heartbeats.
 *
 * HeartbeatService is a tiny stateless helper over ConfigService + fetch —
 * no DB, no sockets. Re-exported by every scheduler module that reports a
 * job (WalletModule, MatchesModule, NotificationsModule); instantiating it
 * per module is free (ConfigService is global).
 */
@Module({
  providers: [HeartbeatService],
  exports: [HeartbeatService],
})
export class HeartbeatModule {}
