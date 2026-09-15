import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsEnum,
  Validate,
  IsDateString,
} from 'class-validator';
import { ReviewBlocksConstraint } from 'src/modules/book-reviews/BookReview.validator';
import type { ReviewBlock } from 'src/modules/book-reviews/BookReview.interface';
import { ReviewStatus } from 'src/generated/prisma/client';

const RATING_MIN = 1;
const RATING_MAX = 5;

export class ReviewParamsDto {
  @ApiProperty({ example: 'uuid-de-la-resena' })
  @IsString()
  uid: string;
}

export class ListReviewsDto {
  @ApiPropertyOptional({ example: 'DRAFT', enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;
}

export class CreateBookReviewDto {
  @ApiProperty({ example: 'uuid-del-libro' })
  @IsString()
  bookId: string;

  @ApiPropertyOptional({ example: 3, description: 'Calificación de 1 a 5' })
  @IsOptional()
  @IsInt()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  rating?: number;

  @ApiPropertyOptional({ example: '2026-01-15' })
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  @ApiPropertyOptional({ example: '2026-02-20' })
  @IsOptional()
  @IsDateString()
  finishedAt?: string;

  @ApiPropertyOptional({ description: 'Las secciones del cuerpo de la reseña.' })
  @IsOptional()
  @Validate(ReviewBlocksConstraint)
  blocks?: ReviewBlock[];
}

export class UpdateBookReviewDto {
  @ApiPropertyOptional({ example: 3, description: 'Calificación de 1 a 5' })
  @IsOptional()
  @IsInt()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  rating?: number;

  @ApiPropertyOptional({ example: '2026-01-15' })
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  @ApiPropertyOptional({ example: '2026-02-20' })
  @IsOptional()
  @IsDateString()
  finishedAt?: string;

  @ApiPropertyOptional({ example: 'DRAFT', enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;

  @ApiPropertyOptional({ description: 'Las secciones del cuerpo de la reseña.' })
  @IsOptional()
  @Validate(ReviewBlocksConstraint)
  blocks?: ReviewBlock[];
}
