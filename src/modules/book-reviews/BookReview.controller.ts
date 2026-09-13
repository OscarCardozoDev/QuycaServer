import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { CurrentUser } from 'src/decorators/currentUser';
import { Institution } from 'src/decorators/institution.decorator';
import type { Institution as InstitutionModel } from 'src/generated/prisma/client';
import { BookReviewService } from './BookReview.service';
import {
  ReviewParamsDto,
  ListReviewsDto,
  CreateBookReviewDto,
  UpdateBookReviewDto,
} from './BookReview.dto';

@ApiTags('book-reviews')
@Controller('book-reviews')
@UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
@RequireContextRole('student', 'self-taught')
export class BookReviewController {
  constructor(private readonly bookReviewService: BookReviewService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar las reseñas del usuario actual',
  })
  list(
    @CurrentUser('uid') uid: string,
    @Query() query: ListReviewsDto,
  ) {
    return this.bookReviewService.list(uid, query.status);
  }

  @Get(':uid')
  @ApiOperation({
    summary: 'Obtener una reseña específica',
  })
  getOne(
    @Param() params: ReviewParamsDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookReviewService.getOne(params.uid, uid);
  }

  @Post()
  @ApiOperation({
    summary: 'Crear una nueva reseña',
  })
  create(
    @Body() body: CreateBookReviewDto,
    @CurrentUser('uid') uid: string,
    @Institution() institution: InstitutionModel,
  ) {
    return this.bookReviewService.create({
      bookId: body.bookId,
      authorId: uid,
      institutionId: institution.uid,
      rating: body.rating,
      startedAt: body.startedAt ? new Date(body.startedAt) : undefined,
      finishedAt: body.finishedAt ? new Date(body.finishedAt) : undefined,
      blocks: body.blocks,
    });
  }

  @Put(':uid')
  @ApiOperation({
    summary: 'Actualizar una reseña',
  })
  update(
    @Param() params: ReviewParamsDto,
    @Body() body: UpdateBookReviewDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookReviewService.update(params.uid, uid, {
      status: body.status,
      rating: body.rating,
      startedAt: body.startedAt ? new Date(body.startedAt) : undefined,
      finishedAt: body.finishedAt ? new Date(body.finishedAt) : undefined,
      blocks: body.blocks,
    });
  }

  @Delete(':uid')
  @ApiOperation({
    summary: 'Eliminar una reseña',
  })
  remove(
    @Param() params: ReviewParamsDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookReviewService.remove(params.uid, uid);
  }
}
