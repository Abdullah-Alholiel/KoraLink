import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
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

  // ── P2-530 (run #304): created-at range forensics ──────────────────────
  // "What aged out last night?" needs a date window on the ledger. ISO-8601
  // DATE strings (YYYY-MM-DD); the DTO wall rejects any other format with a
  // clean 400. Boundary semantics live in the service: createdFrom is
  // INCLUSIVE of that day's Riyadh calendar day, createdTo EXCLUSIVE (so a
  // same-day range returns exactly that one day).
  @ApiPropertyOptional({ description: 'Inclusive created-from date (YYYY-MM-DD, Riyadh day)' })
  @IsOptional()
  @IsISO8601()
  createdFrom?: string;

  @ApiPropertyOptional({ description: 'Exclusive created-to date (YYYY-MM-DD, Riyadh day)' })
  @IsOptional()
  @IsISO8601()
  createdTo?: string;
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
