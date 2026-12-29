import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Status filter — matches wallet_topup_intents.status values. */
export const TOPUP_INTENT_STATUSES = ['pending', 'credited', 'failed'] as const;
export type TopupIntentStatus = (typeof TOPUP_INTENT_STATUSES)[number];

export class ListTopupIntentsDto {
  @ApiPropertyOptional({ enum: TOPUP_INTENT_STATUSES })
  @IsOptional()
  @IsIn(TOPUP_INTENT_STATUSES)
  status?: TopupIntentStatus;

  @ApiPropertyOptional({ description: 'Filter by player user id (uuid)' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Sort key (whitelist enforced server-side; unknown → default order)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(36)
  sortBy?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage: number = 20;
}

/**
 * Admin verify-by-paymentId. The Moyasar-id shape is copied from
 * VerifyTopupDto (wallet/dto/verify-topup.dto.ts) — keep both in sync or
 * single-source them if the shape ever changes (see spec pin).
 */
export class AdminVerifyTopupDto {
  @ApiProperty({ description: 'Moyasar payment id returned by the hosted form' })
  @IsString()
  @Matches(
    /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|pay_[A-Za-z0-9]{10,60})$/,
    { message: 'paymentId must be a Moyasar payment id' },
  )
  paymentId!: string;
}
