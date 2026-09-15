import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsOptional,
  IsArray,
  IsNumber,
  Min,
  Max,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MAX_CONTENIDO_MD } from 'src/common/validation';
import { ProductAuthorDto } from './Product.dto';

/**
 * Fase 5, tarea 5.1/5.2 — el DTO es la barrera ENTERA en estas rutas.
 *
 * Fase 0, tarea 0.1: `SqlInjectionGuard` corre antes que `FileInterceptor`
 * (middleware → guards → interceptors) y no ve el body multipart. `@IsString`
 * y `@MaxLength` acá no son decorado: sin ellos no queda ninguna defensa para
 * `title` y `lyrics`. `title` espeja `Track.title @db.VarChar(100)`.
 *
 * Todo campo de texto de un multipart llega como `string`: `durationSec`
 * necesita `@Type(() => Number)` o `@IsNumber()` falla con 400 siempre.
 */
export class CreateTrackDto {
  @ApiProperty({ example: 'Intro' })
  @IsString()
  @MaxLength(100)
  title: string;

  @ApiPropertyOptional({ example: 215 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(86_400) // 24h, cota generosa contra un valor absurdo — no hay canción de más.
  durationSec?: number;

  // Track.lyrics es @db.Text, sin tope en Postgres. Mismo criterio que
  // CreateChapterDto.contentMd: MAX_CONTENIDO_MD es el techo compartido para
  // columnas Text libres, para no inventar un número nuevo.
  @ApiPropertyOptional({ example: 'Letra de la canción...' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONTENIDO_MD)
  lyrics?: string;
}

export class UpdateTrackDto {
  @ApiPropertyOptional({ example: 'Intro (remaster)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @ApiPropertyOptional({ example: 215 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(86_400)
  durationSec?: number;

  @ApiPropertyOptional({ example: 'Letra nueva...' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONTENIDO_MD)
  lyrics?: string;
}

export class ReorderTracksDto {
  @ApiProperty({
    type: [String],
    example: ['uuid-pista-3', 'uuid-pista-1', 'uuid-pista-2'],
    description:
      'Los uids de TODAS las pistas activas del lanzamiento, en el orden deseado.',
  })
  @IsArray()
  @IsString({ each: true })
  uids: string[];
}

export class UpdateTrackAuthorsDto {
  @ApiProperty({ type: [ProductAuthorDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAuthorDto)
  authors: ProductAuthorDto[];
}
