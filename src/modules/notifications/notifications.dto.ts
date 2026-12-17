import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from './notification-catalog';

/** Un `seq`: solo dígitos, como mucho 19 (cabe en un BIGINT). */
const SEQ = /^\d{1,19}$/;

/** Query del stream. */
export class StreamQueryDto {
  @ApiPropertyOptional({ description: 'Último `seq` visto en la campana; para `unseen` del sync' })
  @IsOptional()
  @Matches(SEQ)
  seen?: string;
}

export class ListNotificationsDto {
  @ApiPropertyOptional({ description: 'Sin él, todas las instituciones' })
  @IsOptional()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({ description: 'Solo las leídas' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  read?: boolean;

  @ApiPropertyOptional({ description: '`seq` del último ítem de la página anterior' })
  @IsOptional()
  @Matches(SEQ)
  cursor?: string;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class UnreadCountDto {
  @ApiPropertyOptional({ description: 'Último `seq` visto al abrir la campana' })
  @IsOptional()
  @Matches(SEQ)
  sinceSeq?: string;
}

export class NotificationParamsDto {
  @ApiProperty()
  @IsUUID()
  uid: string;
}

export class ReadAllDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  institutionId?: string;
}

export class PreferenceItemDto {
  @ApiProperty({ enum: NOTIFICATION_CATEGORIES })
  @IsIn(NOTIFICATION_CATEGORIES)
  category: NotificationCategory;

  @ApiProperty()
  @IsBoolean()
  email: boolean;
}

export class UpdatePreferencesDto {
  @ApiProperty({ type: [PreferenceItemDto] })
  @ValidateNested({ each: true })
  @ArrayMaxSize(NOTIFICATION_CATEGORIES.length)
  @Type(() => PreferenceItemDto)
  preferences: PreferenceItemDto[];
}
