import { Module } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { MediaOrphanScheduler } from './media.orphan-scheduler';

/**
 * Media module (P1-38, run #170) — venue photo upload + public serve.
 * StorageModule is @Global, so StorageService resolves without re-export.
 * MediaOrphanScheduler (P2-428, run #247): daily reap of dispute attachments
 * whose dispute is terminal and past the grace window.
 */
@Module({
  controllers: [MediaController],
  providers: [MediaService, MediaOrphanScheduler],
  exports: [MediaService],
})
export class MediaModule {}
