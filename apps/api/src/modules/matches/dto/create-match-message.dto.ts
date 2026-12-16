import { IsString, MaxLength, IsOptional, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CHAT_PATH_RE } from '../../../common/storage/storage.service';

/**
 * Match chat message (REST fallback to the WS `send-message` path).
 *
 * P1-3 media leg (run #275): `attachmentPath` is OPTIONAL and `content` is
 * now optional TOO — a message is a photo, a text, or both. The
 * both-empty rejection lives in the service guard (MatchesService.sendMessage),
 * which the WS handler mirrors, so REST and WS enforce one predicate.
 * The path must be a MANAGED chat-media path
 * (`/media/chat/<matchId>/<sha256>.<ext>`) minted by
 * POST /media/chat?matchId=… — any foreign/other-surface path 400s at the
 * DTO level, exactly like CreateDisputeDto's evidencePaths pin.
 */
export class CreateMatchMessageDto {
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
      'Managed chat-photo path from POST /media/chat?matchId=… (/media/chat/<matchId>/<sha256>.<ext>)',
  })
  @IsOptional()
  @IsString()
  @Matches(CHAT_PATH_RE, {
    message: 'attachmentPath must be a managed /media/chat/ path.',
  })
  attachmentPath?: string;
}
