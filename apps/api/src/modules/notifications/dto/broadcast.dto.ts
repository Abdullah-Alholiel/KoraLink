import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { UUID_SHAPE, UUID_SHAPE_MSG } from '../../../common/validation/id-shape';

/**
 * P1-45 (run #249 — D-20261202-01): admin push composer DTOs.
 *
 * Caps follow the free-text house convention (dispute reason 1000, chat
 * 2000, admin note 1000): a broadcast subject is a short announcement
 * headline (120) and the body is a push notification payload (500 — real
 * web-push payloads must fit the ~4 KB protocol budget across ALL
 * subscriptions, never per-subscription slicing).
 */
export class AdminBroadcastDto {
  @ApiProperty({ description: 'Broadcast headline (shown as the push title)', minLength: 4, maxLength: 120 })
  @IsString()
  @MinLength(4)
  @MaxLength(120)
  title: string;

  @ApiProperty({ description: 'Broadcast message body (push + bell row)', minLength: 4, maxLength: 500 })
  @IsString()
  @MinLength(4)
  @MaxLength(500)
  body: string;
}

/**
 * Venue-owner variant: same text contract + the venue to scope to. The
 * service re-verifies OWNERSHIP server-side (the DTO only names the venue —
 * a venue id is not an authorization).
 */
export class PartnerBroadcastDto extends AdminBroadcastDto {
  @ApiProperty({ description: 'Venue to broadcast to (must be owned by the caller)' })
  @IsString()
  @Matches(UUID_SHAPE, { message: `venueId ${UUID_SHAPE_MSG}` })
  @MaxLength(36)
  venueId: string;
}
