import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';

/** Admin venue profile edit — mirrors the partner update fields, admin-scoped. */
export class UpdateVenueAdminDto {
  @ApiPropertyOptional({ example: 'Olaya Sports Park' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiPropertyOptional({ example: 'Riyadh' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  city?: string;

  @ApiPropertyOptional({ example: 'Prince Turki Rd, Olaya' })
  @IsOptional()
  @IsString()
  @MinLength(4)
  address?: string;

  @ApiPropertyOptional({ example: ['parking', 'showers', 'cafe'], type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  amenities?: string[];

  @ApiPropertyOptional({ example: 8, description: 'Daily opening hour 0-23' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  open_hour?: number;

  @ApiPropertyOptional({ example: 23, description: 'Daily closing hour 1-24 (exclusive; 24 = midnight)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  close_hour?: number;

  @IsOptional()
  @IsBoolean()
  closed_day_0?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_1?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_2?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_3?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_4?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_5?: boolean;
  @IsOptional()
  @IsBoolean()
  closed_day_6?: boolean;

  // P1-38 (run #170): venue photo paths — same contract as the partner DTO.
  @ApiPropertyOptional({
    example: ['/media/venues/<venueId>/<sha256>.jpg'],
    type: [String],
    description: 'Venue photo paths (max 6, order = display order)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  // Same tightened pattern as the partner DTO (no `..`/`.` segments; jpg/png/webp).
  @Matches(/^\/media\/venues\/(?!\.\.?(?:\/|\$))[A-Za-z0-9-]+(?:\/(?!\.\.?(?:\/|\$))[A-Za-z0-9._-]+)*\.(?:jpg|png|webp)$/, { each: true })
  images?: string[];

  // P2-448 (run #257): venue map pin. Both TOGETHER set venues.location
  // (PostGIS geography); both null TOGETHER clear it; one without the other
  // is a 400 at the service (sentinel contract in 01-program-design.md).
  // IsOptional skips validation for null/undefined, so the service owns the
  // pair semantics; the decorators gate the numeric case.
  @ApiPropertyOptional({ example: 24.7136, nullable: true, type: Number, description: 'Venue pin latitude (-90..90). Send with lng; send both as null to clear the pin.' })
  @IsOptional()
  @IsLatitude()
  lat?: number | null;

  @ApiPropertyOptional({ example: 46.6753, nullable: true, type: Number, description: 'Venue pin longitude (-180..180). Send with lat; send both as null to clear the pin.' })
  @IsOptional()
  @IsLongitude()
  lng?: number | null;
}
