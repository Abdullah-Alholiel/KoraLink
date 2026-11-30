import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  DISPUTE_PATH_RE,
  MAX_DISPUTE_ATTACHMENTS,
} from '../../../common/storage/storage.service';

/**
 * Opens a dispute on a match the user participated in. Most common case is a
 * player appealing a no-show mark (type `no_show`); the enum is shared with the
 * `disputes.type` column so other dispute classes can be added without a
 * schema change.
 */
export class CreateDisputeDto {
  @ApiPropertyOptional({
    enum: ['no_show', 'double_booking', 'pitch_condition', 'unrecognized_charge', 'other'],
    default: 'no_show',
  })
  @IsOptional()
  @IsEnum(['no_show', 'double_booking', 'pitch_condition', 'unrecognized_charge', 'other'])
  type?: 'no_show' | 'double_booking' | 'pitch_condition' | 'unrecognized_charge' | 'other';

  @ApiPropertyOptional({ description: 'Player explanation of the appeal' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /**
   * Run #244: managed evidence image paths returned by POST /media/disputes
   * (`/media/disputes/<disputeId>/<uploadId>.<ext>`). Validated here so a
   * foreign path (venue photo, avatar, external URL, traversal) 400s BEFORE
   * any write; the service re-checks the dispute ownership of each path.
   */
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_DISPUTE_ATTACHMENTS,
    description: 'Managed /media/disputes/... evidence image paths (max 3)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DISPUTE_ATTACHMENTS)
  @IsString({ each: true })
  @Matches(DISPUTE_PATH_RE, {
    each: true,
    message: 'evidencePaths must be managed /media/disputes/ paths.',
  })
  evidencePaths?: string[];
}
