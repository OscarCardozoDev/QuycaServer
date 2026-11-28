import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUrl, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { ChapterParamsDto } from './Chapter.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const HTTPS = { protocols: ['https'], require_protocol: true };

export class IdeaParamsDto extends ChapterParamsDto {
  @ApiProperty({ example: 'uuid-de-la-idea' })
  @IsString()
  ideaUid: string;
}

export class CreateIdeaDto {
  @ApiProperty({ example: 'Si queda muy transparente, agrega más color', maxLength: 255 })
  @IsString()
  @Transform(trim)
  @MinLength(1)
  @MaxLength(255)
  ideaText: string;

  @ApiPropertyOptional({ example: 'https://blog.ejemplo.com/acuarela' })
  @IsOptional()
  @IsUrl(HTTPS)
  @MaxLength(500)
  linkUrl?: string;

  @ApiPropertyOptional({ example: 'c7b1e8a2-0f34-4d6e-9a51-2b7d3f1e4a90' })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  anchorBlockId?: string;
}

export class UpdateIdeaDto {
  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MinLength(1)
  @MaxLength(255)
  ideaText?: string;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'null quita el enlace' })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl(HTTPS)
  @MaxLength(500)
  linkUrl?: string | null;
}
