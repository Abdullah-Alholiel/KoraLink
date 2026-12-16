import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { MediaService } from './media.service';

/**
 * P2-428 dispute-evidence orphan reaper (run #247) + P2-479 chat-photo
 * orphan reaper (run #276).
 *
 * Daily at 06:27 UTC (off-peak; distinct minute from the SLA sweep 06:17 and
 * the notifications sweep 03:07): deletes stored dispute-attachment objects
 * whose dispute reached a terminal status and whose attach evidence is older
 * than the 72h grace window (see MediaService.reapOrphanDisputeAttachments
 * for the exact orphan definition — evidence entries are the source of
 * truth; object age alone never deletes anything). Idempotent by
 * construction; a tick never throws.
 *
 * 06:37 UTC (P2-479): the same shape for match-chat photos — terminal
 * (Completed/Cancelled) matches past the grace window, plus chat prefixes
 * whose match row no longer exists. Message rows are the source of truth;
 * see MediaService.reapOrphanChatAttachments. Never throws.
 */
@Injectable()
export class MediaOrphanScheduler {
  private readonly logger = new Logger(MediaOrphanScheduler.name);

  constructor(private readonly media: MediaService) {}

  @Cron('27 6 * * *', { name: 'media-orphan-dispute-sweep' })
  async handleOrphanSweep(): Promise<void> {
    try {
      const deleted = await this.media.reapOrphanDisputeAttachments();
      if (deleted > 0) {
        this.logger.log(`orphan dispute-attachment sweep deleted ${deleted} object(s)`);
      }
    } catch (err) {
      this.logger.error(`orphan dispute-attachment tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'media.orphanScheduler' } });
    }
  }

  @Cron('37 6 * * *', { name: 'media-orphan-chat-sweep' })
  async handleChatOrphanSweep(): Promise<void> {
    try {
      const deleted = await this.media.reapOrphanChatAttachments();
      if (deleted > 0) {
        this.logger.log(`orphan chat-attachment sweep deleted ${deleted} object(s)`);
      }
    } catch (err) {
      this.logger.error(`orphan chat-attachment tick failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'media.orphanScheduler' } });
    }
  }
}
