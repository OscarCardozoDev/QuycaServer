import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsDateString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { HORA_HHMM, HORA_HHMM_MSG } from 'src/common/validation';

const FECHA_YMD = /^\d{4}-\d{2}-\d{2}$/;
const FECHA_YMD_MSG = 'Formato YYYY-MM-DD';

export class ClassParamsDto {
  @ApiProperty({ example: 'uuid-de-la-clase' })
  @IsUUID()
  uid: string;
}

export class AttendanceParamsDto {
  @ApiProperty({ example: 'uuid-de-la-clase' })
  @IsUUID()
  uid: string;

  @ApiProperty({ example: 'uuid-del-registro-de-asistencia' })
  @IsUUID()
  attendanceUid: string;
}

export class GroupParamDto {
  @ApiProperty({ example: 'uuid-del-grupo' })
  @IsUUID()
  groupId: string;
}

export class GetClassesDto {
  @ApiPropertyOptional({ example: '2025-04-01T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: '2025-06-30T23:59:59.000Z' })
  @IsOptional()
  @IsDateString()
  to?: string;
}

/** Rango del calendario: solo fecha (YYYY-MM-DD). El tope de 62 días lo valida el service. */
export class CalendarRangeDto {
  @ApiProperty({ example: '2026-09-28' })
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from: string;

  @ApiProperty({ example: '2026-11-08' })
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to: string;
}

export class CreateClassDto {
  @ApiProperty({ example: 'uuid-del-grupo' })
  @IsString()
  groupId: string;

  @ApiProperty({ example: '2025-05-10T00:00:00.000Z' })
  @IsDateString()
  date: string;

  @ApiProperty({ example: '14:00' })
  @IsString()
  @Matches(HORA_HHMM, { message: HORA_HHMM_MSG })
  startTime: string;

  @ApiProperty({ example: '16:00' })
  @IsString()
  @Matches(HORA_HHMM, { message: HORA_HHMM_MSG })
  endTime: string;

  @ApiPropertyOptional({ example: 'Técnica de acuarela' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  topic?: string;
}

export class UpdateTopicDto {
  @ApiPropertyOptional({ example: 'Técnica de acuarela' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  topic?: string;

  @ApiPropertyOptional({
    example: 'Se practicó mezcla de colores y fondos húmedos',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  review?: string;
}

export class AttendDto {
  @ApiProperty({ example: 'uuid-de-la-clase' })
  @IsString()
  classId: string;
}

export class CancelClassDto {
  @ApiProperty({ example: 'El profesor está enfermo', maxLength: 300 })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  @Matches(/\S/, { message: 'reason must not be blank' })
  reason: string;
}

export class RescheduleClassDto {
  @ApiProperty({ example: '2026-10-20' })
  @IsDateString()
  @Matches(FECHA_YMD, { message: FECHA_YMD_MSG })
  date: string;

  @ApiProperty({ example: '14:00' })
  @IsString()
  @Matches(HORA_HHMM, { message: HORA_HHMM_MSG })
  startTime: string;

  @ApiProperty({ example: '16:00' })
  @IsString()
  @Matches(HORA_HHMM, { message: HORA_HHMM_MSG })
  endTime: string;
}

export class CancelRangeDto {
  @ApiProperty({ example: 'uuid-del-grupo' })
  @IsUUID()
  groupId: string;

  @ApiProperty({ example: '2026-10-19' })
  @IsDateString()
  @Matches(FECHA_YMD, { message: FECHA_YMD_MSG })
  from: string;

  @ApiProperty({ example: '2026-10-21' })
  @IsDateString()
  @Matches(FECHA_YMD, { message: FECHA_YMD_MSG })
  to: string;

  @ApiProperty({ example: 'Semana de receso', maxLength: 300 })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  @Matches(/\S/, { message: 'reason must not be blank' })
  reason: string;
}
