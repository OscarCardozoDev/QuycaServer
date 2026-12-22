import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  Req,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { AnyMember } from 'src/permissions/permissions';
import { StudyService } from './Study.service';
import { StudyConfigGuard } from './Study.config';
import {
  StudyConfigDto,
  StudyItemDto,
  StudyItemParamsDto,
  StudyLessonParamsDto,
} from './Study.dto';

@ApiTags('lessons')
@UseGuards(AuthGuard, TenantGuard)
@Controller('lessons/:lessonId/study')
export class StudyController {
  constructor(private readonly studyService: StudyService) {}

  @AnyMember()
  @Get()
  @ApiOperation({
    summary: 'Herramientas recomendadas, de otros estudiantes y propias',
  })
  read(
    @Param() params: StudyLessonParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.read(params.lessonId, uid, req.contextRole || '');
  }

  @AnyMember()
  @Post('mine')
  @UseGuards(StudyConfigGuard)
  @HttpCode(200)
  @ApiOperation({ summary: 'Agregar una herramienta a mi lista' })
  addMine(
    @Param() p: StudyLessonParamsDto,
    @Body() body: StudyItemDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.addMine(
      p.lessonId,
      body,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Patch('mine/:itemId')
  @UseGuards(StudyConfigGuard)
  @ApiOperation({
    summary: 'Cambiar los ajustes de una herramienta de mi lista',
  })
  updateMine(
    @Param() p: StudyItemParamsDto,
    @Body() body: StudyConfigDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.updateMine(
      p.lessonId,
      p.itemId,
      body.config,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Delete('mine/:itemId')
  @ApiOperation({ summary: 'Quitar una herramienta de mi lista' })
  removeMine(
    @Param() p: StudyItemParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.removeMine(
      p.lessonId,
      p.itemId,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Post('recommendations')
  @UseGuards(StudyConfigGuard)
  @HttpCode(200)
  @ApiOperation({ summary: 'Recomendar una herramienta en la lección' })
  addRecommendation(
    @Param() p: StudyLessonParamsDto,
    @Body() body: StudyItemDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.addRecommendation(
      p.lessonId,
      body,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Patch('recommendations/:itemId')
  @UseGuards(StudyConfigGuard)
  @ApiOperation({ summary: 'Cambiar los ajustes de una recomendación' })
  updateRecommendation(
    @Param() p: StudyItemParamsDto,
    @Body() body: StudyConfigDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.updateRecommendation(
      p.lessonId,
      p.itemId,
      body.config,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Delete('recommendations/:itemId')
  @ApiOperation({ summary: 'Quitar una recomendación de la lección' })
  removeRecommendation(
    @Param() p: StudyItemParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.studyService.removeRecommendation(
      p.lessonId,
      p.itemId,
      uid,
      req.contextRole || '',
    );
  }
}
