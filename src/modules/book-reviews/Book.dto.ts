import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsUUID,
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
} from 'class-validator';

/** Rango sensible para el año de publicación: de la imprenta a diez años a futuro. */
const PUBLISHED_AT_MIN = 1450;
const PUBLISHED_AT_MAX = 2100;

/** Un libro de más de 20.000 páginas es un error de tipeo, no un dato real. */
const PAGES_MAX = 20_000;

export class BookParamsDto {
  @ApiProperty({ example: 'uuid-del-libro' })
  @IsString()
  uid: string;
}

export class SearchBooksDto {
  @ApiPropertyOptional({ example: 'cien años de soledad' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class GetOrCreateBookDto {
  @ApiProperty({ example: 'Cien años de soledad' })
  @IsString()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'Gabriel García Márquez' })
  @IsString()
  @MaxLength(150)
  author: string;

  @ApiPropertyOptional({ example: 'Realismo mágico' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  genre?: string;

  @ApiPropertyOptional({ example: 1967 })
  @IsOptional()
  @IsInt()
  @Min(PUBLISHED_AT_MIN)
  @Max(PUBLISHED_AT_MAX)
  publishedAt?: number;

  @ApiPropertyOptional({ example: 471 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PAGES_MAX)
  pages?: number;

  // La portada se sube por `POST /photos/create` con `folder: 'books'` y acá
  // se ata su uid al libro. No hay endpoint de portada propio: el de fotos ya
  // valida la carpeta contra MEDIA_FOLDERS y pasa por `resolveFolder()`.
  @ApiPropertyOptional({ example: 'uuid-de-la-foto' })
  @IsOptional()
  @IsUUID()
  coverPhotoId?: string;
}

export class UpdateBookDto {
  @ApiPropertyOptional({ example: 'Realismo mágico' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  genre?: string;

  @ApiPropertyOptional({ example: 1967 })
  @IsOptional()
  @IsInt()
  @Min(PUBLISHED_AT_MIN)
  @Max(PUBLISHED_AT_MAX)
  publishedAt?: number;

  @ApiPropertyOptional({ example: 471 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(PAGES_MAX)
  pages?: number;

  // La portada se sube por `POST /photos/create` con `folder: 'books'` y acá
  // se ata su uid al libro. No hay endpoint de portada propio: el de fotos ya
  // valida la carpeta contra MEDIA_FOLDERS y pasa por `resolveFolder()`.
  @ApiPropertyOptional({ example: 'uuid-de-la-foto' })
  @IsOptional()
  @IsUUID()
  coverPhotoId?: string;
}

/**
 * Corregir la identidad de un libro: solo docentes e institución.
 *
 * Aparte de `UpdateBookDto` porque es otra ruta con otro gate de roles. El
 * título y el autor los comparten todos los que reseñaron ese libro; género,
 * año y páginas los completa cualquier estudiante.
 */
export class UpdateBookIdentityDto {
  @ApiPropertyOptional({ example: 'Cien años de soledad' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ example: 'Gabriel García Márquez' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  author?: string;
}
