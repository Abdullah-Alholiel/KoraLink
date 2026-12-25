import { IsString, IsNotEmpty, MaxLength, IsOptional, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DM_PATH_RE } from '../../../common/storage/storage.service';

/**
 * DM message (REST fallback to the WS `send-dm` path).
 *
 * P2-482 (run #294): `attachmentPath` is OPTIONAL and `content` is optional
 * TOO — a message is a photo, a text, or both. The both-empty rejection lives
 * in the service guard (ConversationsService.sendMessage), which the WS
 * handler mirrors, so REST and WS enforce one predicate. The path must be a
 * MANAGED dm-media path (`/media/dm/<conversationId>/<sha256>.<ext>`) minted
 * by POST /media/dm?conversationId=… — any foreign/other-surface path 400s
 * at the DTO level, exactly like CreateMatchMessageDto's chat pin.
 */
export class SendMessageDto {
  // NOTE: content is OPTIONAL and carries NO @IsNotEmpty — a photo-only
  // message sends content: '' (run #294 LIVE-E2E catch: IsNotEmpty fired
  // before the service's both-empty guard and 400'd every photo-only send).
  // The both-empty rejection lives in ConversationsService.sendMessage.
  @ApiPropertyOptional({ description: 'Message content (omit for a photo-only message)', maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  content?: string;

  @ApiPropertyOptional({
    description: 'Client-generated idempotency key (retries deduplicate)',
    maxLength: 36,
  })
  @IsOptional()
  @IsString()
  @MaxLength(36)
  clientMessageId?: string;

  @ApiPropertyOptional({
    description:
      'Managed DM-photo path from POST /media/dm?conversationId=… (/media/dm/<conversationId>/<sha256>.<ext>)',
  })
  @IsOptional()
  @IsString()
  @Matches(DM_PATH_RE, {
    message: 'attachmentPath must be a managed /media/dm/ path.',
  })
  attachmentPath?: string;
}
