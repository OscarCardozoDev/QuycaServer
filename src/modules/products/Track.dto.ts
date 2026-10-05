import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsString,
  IsOptional,
  IsArray,
  IsEnum,
  IsNumber,
  IsUUID,
  Min,
  Max,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MAX_CONTENIDO_MD } from 'src/common/validation';
import { ReleaseType } from 'src/generated/prisma/client';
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

/** `searchBy` no tiene enum de Prisma — es puramente de la búsqueda pública, vive solo acá. */
export enum TrackSearchBy {
  CANCION = 'cancion',
  /** Nombre del lanzamiento (`product.name`): así un álbum se encuentra como álbum. */
  ALBUM = 'album',
  ARTISTA = 'artista',
  INSTITUCION = 'institucion',
}

/**
 * Fase 6, tarea 6.2 — `GET /tracks/public`. Sin campos que agregue un guard
 * (es público, sin sesión): el service recibe este DTO tal cual, mismo
 * criterio que `GetProductsDto` en `getAll`/`getGalleryHome`.
 */
export class GetPublicTracksDto {
  /**
   * Una pista puntual, por uid. Es lo que hace que `/music/:uid` sea un link
   * compartible de verdad: sin esto, la ficha solo abre si la pista cayó en la
   * página que la galería ya tenía cargada, y cualquier link a una canción más
   * vieja abre en vacío.
   *
   * No es un endpoint nuevo: es el mismo `where`, con una condición más, así
   * que el filtro de APPROVED sigue siendo el mismo y no hay una segunda
   * puerta que mantener sincronizada.
   */
  @ApiPropertyOptional({ example: 'b4fa2024-0da5-49a9-bc29-2417515e118c' })
  @IsOptional()
  @IsUUID()
  uid?: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  page?: number = 1;

  @ApiPropertyOptional({ example: 10, default: 10 })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  limit?: number = 10;

  /** Acepta los tres: SINGLE, EP y ALBUM — las cuatro píldoras del diseño (con "All" = sin filtro). */
  @ApiPropertyOptional({ enum: ReleaseType, example: ReleaseType.ALBUM })
  @IsOptional()
  @IsEnum(ReleaseType)
  releaseType?: ReleaseType;

  /** Texto libre de la barra de búsqueda. */
  @ApiPropertyOptional({ example: 'Intro' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Qué campo busca `q`. Default `cancion` cuando viene `q` sin `searchBy`. */
  @ApiPropertyOptional({ enum: TrackSearchBy, example: TrackSearchBy.CANCION })
  @IsOptional()
  @IsEnum(TrackSearchBy)
  searchBy?: TrackSearchBy;

  /**
   * "Más del artista" — por UID, nunca por nombre: dos artistas se pueden
   * llamar igual y buscar por texto mezclaría obra ajena. Independiente de
   * `q`/`searchBy`, se puede combinar con ellos.
   */
  @ApiPropertyOptional({ example: 'aa35ee0c-f81a-4739-aa4c-af4cdfa820d3' })
  @IsOptional()
  @IsUUID()
  authorId?: string;

  /**
   * Todas las pistas de un lanzamiento — la ficha del álbum/EP. Sin esto la
   * lista salía del pool que la galería ya tenía cargado, cortado por la
   * búsqueda y el `limit`. Mismo `where` público: no abre otra puerta.
   */
  @ApiPropertyOptional({ example: 'b4fa2024-0da5-49a9-bc29-2417515e118c' })
  @IsOptional()
  @IsUUID()
  productId?: string;
}
