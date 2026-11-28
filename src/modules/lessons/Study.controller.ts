import { Controller, Get, Put, Delete, Param, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { AnyMember } from 'src/permissions/permissions';
import { StudyService } from './Study.service';
import { StudyLessonParamsDto, StudySlugParamsDto } from './Study.dto';

@ApiTags('lessons')
@UseGuards(AuthGuard, TenantGuard)
@Controller('lessons/:lessonId/study')
export class StudyController {
  constructor(private readonly studyService: StudyService) {}

  @AnyMember()
  @Get()
  @ApiOperation({ summary: 'Herramientas recomendadas, de otros estudiantes y propias' })
  read(
    @Param() params: StudyLessonParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.read(params.lessonId, uid, req.contextRole || '');
  }

  @AnyMember()
  @Put('mine/:slug')
  @ApiOperation({ summary: 'Agregar una herramienta a mi lista' })
  addMine(
    @Param() p: StudySlugParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.addMine(p.lessonId, p.slug, uid, req.contextRole || '');
  }

  @AnyMember()
  @Delete('mine/:slug')
  @ApiOperation({ summary: 'Quitar una herramienta de mi lista' })
  removeMine(
    @Param() p: StudySlugParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.removeMine(p.lessonId, p.slug, uid, req.contextRole || '');
  }

  @AnyMember()
  @Put('recommendations/:slug')
  @ApiOperation({ summary: 'Recomendar una herramienta en la lección' })
  addRecommendation(
    @Param() p: StudySlugParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.addRecommendation(p.lessonId, p.slug, uid, req.contextRole || '');
  }

  @AnyMember()
  @Delete('recommendations/:slug')
  @ApiOperation({ summary: 'Quitar una recomendación de la lección' })
  removeRecommendation(
    @Param() p: StudySlugParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.removeRecommendation(p.lessonId, p.slug, uid, req.contextRole || '');
  }
}
