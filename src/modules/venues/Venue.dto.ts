import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsISO8601,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { BookingStatus, EventType, VenueAmenity, VenueKind, VenuePhotoKind } from 'src/generated/prisma/client';
import { WALL_TIME_RE } from 'src/utils/institutionTime';

// ─── Params ──────────────────────────────────────────────────────────────────

export class VenueIdParamDto {
  @ApiProperty() @IsUUID() id: string;
}

export class VenueBlockParamsDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty() @IsUUID() blockId: string;
}

export class VenuePhotoParamsDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty() @IsUUID() photoId: string;
}

export class VenueSlugParamDto {
  @ApiProperty({ example: 'hall-de-prueba' })
  @IsString()
  @MaxLength(60)
  slug: string;
}

// ─── Espacio ─────────────────────────────────────────────────────────────────

/**
 * Un borrador solo exige lo que no tiene valor por defecto en la base: nombre,
 * tipo y ciudad. Lo demás se exige al publicar (`missingForPublish`).
 * `institutionId`, `slug` y `isPublished` nunca viajan aquí.
 */
export class CreateVenueDto {
  @ApiProperty({ example: 'Auditorio Mayor' })
  @IsString() @MinLength(1) @MaxLength(100)
  name: string;

  @ApiProperty({ enum: VenueKind })
  @IsEnum(VenueKind)
  kind: VenueKind;

  @ApiProperty({ example: 'Tunja' })
  @IsString() @MinLength(1) @MaxLength(80)
  city: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({ description: 'Calle y barrio, sin número' })
  @IsOptional() @IsString() @MaxLength(200)
  address?: string;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-90) @Max(90)
  latitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-180) @Max(180)
  longitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000)
  seats?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000)
  standingCapacity?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000)
  areaM2?: number;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000)
  layout?: string;

  @ApiPropertyOptional({ enum: VenueAmenity, isArray: true })
  @IsOptional() @IsArray() @IsEnum(VenueAmenity, { each: true })
  amenities?: VenueAmenity[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30)
  contactPhone?: string;

  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(120)
  contactEmail?: string;
}

export class UpdateVenueDto extends PartialType(CreateVenueDto) {}

export class PublishVenueDto {
  @ApiProperty() @IsBoolean() isPublished: boolean;
}

export class BookableVenueDto {
  @ApiProperty() @IsBoolean() isBookable: boolean;
}

// ─── Horario, bloqueos y fotos ───────────────────────────────────────────────

export class ScheduleSlotDto {
  @ApiProperty({ description: '0 = domingo' })
  @IsInt() @Min(0) @Max(6)
  dayOfWeek: number;

  @ApiProperty({ example: 960 }) @IsInt() @Min(0) @Max(1439)
  opensMin: number;

  @ApiProperty({ example: 1440 }) @IsInt() @Min(1) @Max(1440)
  closesMin: number;
}

export class SetScheduleDto {
  @ApiProperty({ type: [ScheduleSlotDto] })
  @IsArray() @ArrayMaxSize(70) @ValidateNested({ each: true })
  @Type(() => ScheduleSlotDto)
  slots: ScheduleSlotDto[];
}

export class CreateVenueBlockDto {
  @ApiProperty({ example: '2027-02-06T18:00', description: 'Hora de pared en la zona del espacio' })
  @Matches(WALL_TIME_RE, { message: 'startsAt debe ser YYYY-MM-DDTHH:mm' })
  startsAt: string;

  @ApiProperty({ example: '2027-02-06T20:00' })
  @Matches(WALL_TIME_RE, { message: 'endsAt debe ser YYYY-MM-DDTHH:mm' })
  endsAt: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200)
  reason?: string;
}

/** La carpeta no viaja: la pone el servidor (`'venues'`). */
export class AddVenuePhotoDto {
  @ApiProperty({ example: '/9j/4AAQSkZJRgAB...' }) @IsString()
  base64: string;

  @ApiProperty({ example: 'fachada.jpeg' }) @IsString() @MaxLength(100)
  name: string;

  @ApiProperty({ enum: VenuePhotoKind }) @IsEnum(VenuePhotoKind)
  kind: VenuePhotoKind;
}

// ─── Lecturas ────────────────────────────────────────────────────────────────

export class ListVenuesDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ enum: VenueKind }) @IsOptional() @IsEnum(VenueKind)
  kind?: VenueKind;

  @ApiPropertyOptional({ example: '2027-02-08' })
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  freeOn?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  minCapacity?: number;

  @ApiPropertyOptional({ description: 'Separadas por coma: PIANO,WIFI' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray() @IsEnum(VenueAmenity, { each: true })
  amenities?: VenueAmenity[];
}

/** Selector de espacio de un evento: ciudad y franja en hora de pared de la institución activa. */
export class VenueForEventDto {
  @ApiProperty() @IsString() @MaxLength(80)
  city: string;

  @ApiProperty({ example: '2027-02-06T18:00' })
  @Matches(WALL_TIME_RE, { message: 'startsAt debe ser YYYY-MM-DDTHH:mm' })
  startsAt: string;

  @ApiProperty({ example: '2027-02-06T20:00' })
  @Matches(WALL_TIME_RE, { message: 'endsAt debe ser YYYY-MM-DDTHH:mm' })
  endsAt: string;
}

export class VenueDirectoryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80)
  city?: string;
}

export class VenueAvailabilityDto {
  @ApiProperty({ example: '2027-02-01T05:00:00.000Z' }) @IsISO8601({ strict: true })
  from: string;

  @ApiProperty({ example: '2027-03-01T05:00:00.000Z' }) @IsISO8601({ strict: true })
  to: string;
}

export class VenueEventsDto {
  @ApiPropertyOptional({ enum: ['upcoming', 'past'] })
  @IsOptional() @IsIn(['upcoming', 'past'])
  when?: 'upcoming' | 'past';

  @ApiPropertyOptional({ example: '2027-02' })
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;

  @ApiPropertyOptional({ enum: EventType }) @IsOptional() @IsEnum(EventType)
  type?: EventType;
}

// ─── Solicitudes ─────────────────────────────────────────────────────────────

/** Sin `requesterId` ni `institutionId`: salen de la sesión y del espacio. */
export class CreateVenueBookingDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100)
  title: string;

  @ApiProperty({ enum: EventType }) @IsEnum(EventType)
  activityType: EventType;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(1000)
  description: string;

  @ApiProperty({ example: '2027-02-06T18:00', description: 'Hora de pared en la zona del espacio' })
  @Matches(WALL_TIME_RE, { message: 'startsAt debe ser YYYY-MM-DDTHH:mm' })
  startsAt: string;

  @ApiProperty({ example: '2027-02-06T20:00' })
  @Matches(WALL_TIME_RE, { message: 'endsAt debe ser YYYY-MM-DDTHH:mm' })
  endsAt: string;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80)
  contactName: string;

  @ApiProperty() @IsEmail() @MaxLength(120)
  contactEmail: string;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(30)
  contactPhone: string;
}

export class ListVenueBookingsDto {
  @ApiPropertyOptional({ enum: BookingStatus }) @IsOptional() @IsEnum(BookingStatus)
  status?: BookingStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  venueId?: string;
}

export const BOOKING_DECISIONS = ['ACCEPT', 'REJECT', 'CANCEL', 'CANCEL_FORCE_MAJEURE'] as const;
export type BookingDecision = (typeof BOOKING_DECISIONS)[number];

export class RespondVenueBookingDto {
  @ApiProperty({ enum: BOOKING_DECISIONS }) @IsIn(BOOKING_DECISIONS)
  decision: BookingDecision;

  @ApiPropertyOptional({ description: 'Obligatoria al rechazar o cancelar' })
  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}

export class MyVenueBookingsDto {
  @ApiPropertyOptional({ enum: ['active', 'closed'] })
  @IsOptional() @IsIn(['active', 'closed'])
  scope?: 'active' | 'closed';
}

export class CancelMyVenueBookingDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(500)
  reason: string;
}
