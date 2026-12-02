import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { MediaService } from './media.service';

/**
 * P2-428 dispute-evidence orphan reaper (run #247).
 *
 * Daily at 06:27 UTC (off-peak; distinct minute from the SLA sweep 06:17 and
 * the notifications sweep 03:07): deletes stored dispute-attachment objects
 * whose dispute reached a terminal status and whose attach evidence is older
 * than the 72h grace window (see MediaService.reapOrphanDisputeAttachments
 * for the exact orphan definition — evidence entries are the source of
 * truth; object age alone never deletes anything). Idempotent by
 * construction; a tick never throws.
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
}
