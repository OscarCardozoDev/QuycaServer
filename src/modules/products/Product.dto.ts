import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  IsNumber,
  IsBoolean,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { ProductStatus } from './Product.interface';
import { ReleaseType } from 'src/generated/prisma/client';
import { MEDIA_FOLDERS } from 'src/utils/photosManagement';

export class ProductAuthorDto {
  @ApiProperty({ example: 'aa35ee0c-f81a-4739-aa4c-af4cdfa820d3' })
  @IsString()
  userId: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  isAuthor: boolean;
}

export class ProductImageDto {
  @ApiProperty({ example: '/9j/4AAQSkZJRgAB...' })
  @IsString()
  base64: string;

  @ApiProperty({ example: 'obra.jpeg' })
  @IsString()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'products' })
  // Conjunto cerrado, no texto libre: `folder` es un segmento de ruta en disco.
  // La barrera real esta en resolveFolder() (src/utils/photosManagement.ts);
  // esto es el refuerzo en el borde.
  @IsIn(MEDIA_FOLDERS)
  folder: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isMain?: boolean;
}

/**
 * Fase 6, tarea 6.1 — guarda G11. Lista blanca de hosts para el link
 * externo de video: `@IsUrl` por sí solo acepta cualquier `https://` válido,
 * y sin la lista un `javascript:` pasa disfrazado de "otro protocolo" o un
 * host cualquiera queda embebido en el iframe del frontend. Ver
 * documentacion/Decisiones/Validacion-de-Entradas.md.
 */
const ALLOWED_VIDEO_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'vimeo.com',
  'www.vimeo.com',
]);

@ValidatorConstraint({ name: 'isAllowedVideoHost', async: false })
class IsAllowedVideoHostConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        ALLOWED_VIDEO_HOSTS.has(url.hostname.toLowerCase())
      );
    } catch {
      return false;
    }
  }
  defaultMessage(): string {
    return 'videoUrl debe ser un link https de YouTube o Vimeo';
  }
}

/**
 * `PUT /products/:uid/video` — el link externo. El archivo propio no lleva
 * DTO: llega por `FileInterceptor('video', ...)`, mismo criterio que
 * `CreateTrackDto`/`audio`. `videoUrl` es opcional porque el mismo endpoint
 * también acepta el archivo; el servicio exige que venga uno de los dos.
 */
export class SetVideoDto {
  @ApiPropertyOptional({
    example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @Validate(IsAllowedVideoHostConstraint)
  @MaxLength(500)
  videoUrl?: string;
}

export class ProductParamsDto {
  @ApiProperty({ example: 'b4fa2024-0da5-49a9-bc29-2417515e118c' })
  @IsString()
  uid: string;
}

export class GetProductsDto {
  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  page?: number = 1;

  @ApiPropertyOptional({ example: 10, default: 10 })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  // La ruta es pública: sin tope, una petición pide la galería entera.
  @Max(60)
  limit?: number = 10;

  @ApiPropertyOptional({ example: 'a270cbc6-60b1-4853-93e7-2ab2ae2afa4e"' })
  @IsOptional()
  @IsString()
  styleId?: string;

  /** Slug de GroupCategory: `artes`, `teatro`, `danzas`, `musica`, `canto`. */
  @ApiPropertyOptional({ example: 'musica' })
  @IsOptional()
  @IsString()
  categorySlug?: string;

  /**
   * Acota al grupo activo del sidebar. Sin esto, `GET /products/mine` mezcla
   * las obras de todos los grupos de la institución en una sola bandeja: quien
   * está parado en MÚSICA veía también las que subió en ARTES.
   */
  @ApiPropertyOptional({ example: 'a270cbc6-60b1-4853-93e7-2ab2ae2afa4e' })
  @IsOptional()
  @IsUUID()
  groupId?: string;
}

export class ReviewQueueQueryDto {
  @ApiPropertyOptional({ example: 20, default: 20, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 20;

  /** Acota la lista (no los totales) a un grupo, para el filtro del widget. */
  @ApiPropertyOptional({ example: 'a270cbc6-60b1-4853-93e7-2ab2ae2afa4e' })
  @IsOptional()
  @IsUUID()
  groupId?: string;
}

export class RecentProductsQueryDto {
  @ApiPropertyOptional({ example: 12, default: 12, minimum: 1, maximum: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  limit?: number = 12;
}

export class CreateProductDto {
  @ApiProperty({ example: 'Mi hermosa novia' })
  @IsString()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'Obra hecha en acuarela' })
  @IsString()
  @MaxLength(500)
  description: string;

  @ApiPropertyOptional({ example: 99999 })
  @IsOptional()
  @IsNumber()
  price?: number;

  @ApiProperty({ example: '2025-07-29' })
  @IsString()
  madeAt: string;

  @ApiProperty({ example: 'b4fa2024-0da5-49a9-bc29-2417515e118c' })
  @IsString()
  groupId: string;

  /**
   * SINGLE | EP | ALBUM. Obligatorio donde la categoría acepta AUDIO, prohibido
   * donde no — lo decide `assertReleaseType`, no el cliente.
   *
   * Guardado explícito y NUNCA derivado de `tracks.length`: un EP de cuatro
   * pistas y un álbum de cuatro pistas son indistinguibles por conteo.
   */
  @ApiPropertyOptional({ enum: ReleaseType, example: ReleaseType.ALBUM })
  @IsOptional()
  @IsEnum(ReleaseType)
  releaseType?: ReleaseType;

  /**
   * Ficha técnica de la obra. Su forma la decide `GroupCategory.metadataSchema`
   * (visual | sonoro | escenico | audiovisual), así que el DTO **no puede**
   * enumerar sus campos: acá solo se exige que sea un objeto. Quien valida la
   * forma, las claves permitidas y los techos es `assertMetadataValid`, con el
   * esquema resuelto por el servidor desde la categoría del grupo — el cliente
   * nunca manda el esquema (guarda G8), o elegiría el que valida lo que quiere
   * escribir.
   */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { technique: 'Acuarela', widthCm: 30, isSold: false },
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @ApiProperty({ type: [ProductAuthorDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAuthorDto)
  authors: ProductAuthorDto[];

  @ApiPropertyOptional({ type: [String], example: ['Expresionismo'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  styles?: string[];

  @ApiPropertyOptional({ type: [ProductImageDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductImageDto)
  images?: ProductImageDto[];

}

// ─── Actualizar status de UNA obra (aprobar o negar) ─────────────────────────
// El uid viene del @Param, no del body.
// feedback es requerido solo cuando status === 'REJECTED'.

export class UpdateProductStatusDto {
  // Solo el resultado de una revisión: aceptar cualquier `ProductStatus`
  // dejaba devolver una obra a DRAFT o aprobar un borrador.
  @ApiProperty({ enum: [ProductStatus.APPROVED, ProductStatus.REJECTED], example: ProductStatus.APPROVED })
  @IsIn([ProductStatus.APPROVED, ProductStatus.REJECTED])
  status: ProductStatus;

  @ApiPropertyOptional({ example: 'La resolución de la imagen es muy baja.' })
  @ValidateIf((o) => o.status === ProductStatus.REJECTED)
  @IsString()
  @MaxLength(300)
  feedback: string;
}

// ─── Moderación ──────────────────────────────────────────────────────

export class SetProductVisibilityDto {
  @ApiProperty({
    example: true,
    description: 'true oculta la obra de lo público',
  })
  @IsBoolean()
  hidden: boolean;
}

// ─── Aprobar VARIAS obras a la vez ───────────────────────────────────────────
// No necesita status: siempre es APPROVED.
// El frontend manda solo los UIDs seleccionados.

export class ApproveManyDto {
  @ApiProperty({
    type: [String],
    example: [
      'aa35ee0c-f81a-4739-aa4c-af4cdfa820d3',
      'b4fa2024-0da5-49a9-bc29-2417515e118c',
    ],
  })
  @IsArray()
  @IsString({ each: true })
  productIds: string[];
}

// ─── DTO para imágenes en el update ──────────────────────────────────────────
export class UpdateProductImageDto {
  @ApiPropertyOptional({ example: 'uuid-foto' })
  @IsOptional()
  @IsString()
  uid?: string;

  @ApiPropertyOptional({ example: '/9j/4AAQSkZJRgAB...' })
  @IsOptional()
  @IsString()
  base64?: string;

  @ApiPropertyOptional({ example: 'foto.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 'products' })
  @IsOptional()
  @IsIn(MEDIA_FOLDERS)
  folder?: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  isMain: boolean;

  @ApiProperty({ example: false })
  @IsBoolean()
  isExisting: boolean;
}

export class UpdateProductDto {
  @ApiPropertyOptional({ example: 'Nuevo nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 'Nueva descripción' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ example: 50000 })
  @IsOptional()
  @IsNumber()
  price?: number;

  @ApiPropertyOptional({ example: '2025-07-29' })
  @IsOptional()
  @IsString()
  madeAt?: string;

  /** SINGLE | EP | ALBUM. Ver `CreateProductDto.releaseType`. */
  @ApiPropertyOptional({ enum: ReleaseType, example: ReleaseType.EP })
  @IsOptional()
  @IsEnum(ReleaseType)
  releaseType?: ReleaseType;

  /** Ficha técnica. Ver el comentario en `CreateProductDto.metadata`: la valida
   *  `assertMetadataValid` contra el esquema de la categoría **del producto**,
   *  no contra uno que mande el cliente. */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { technique: 'Óleo', isSold: true },
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  styles?: string[];

  @ApiPropertyOptional({ type: [ProductAuthorDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAuthorDto)
  authors?: ProductAuthorDto[];

  @ApiPropertyOptional({ type: [UpdateProductImageDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateProductImageDto)
  images?: UpdateProductImageDto[];

}
