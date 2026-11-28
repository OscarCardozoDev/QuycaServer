import {
  Controller, Get, Post, Put, Delete, Patch, Body, Param, UseGuards, Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { LessonService } from './Lesson.service';
import { ChapterService } from './Chapter.service';
import {
  ChapterParamsDto, ChapterCheckParamsDto, CreateChapterDto, UpdateChapterDto, ReorderChaptersDto,
} from './Chapter.dto';
import { AnyMember } from 'src/permissions/permissions';

@ApiTags('lessons')
@UseGuards(AuthGuard, TenantGuard)
@Controller('lessons/:lessonId/chapters')
export class ChapterController {
  constructor(
    private readonly lessonService: LessonService,
    private readonly chapterService: ChapterService,
  ) {}

  @AnyMember()
  @Get()
  @ApiOperation({ summary: 'Capítulos de una lección, ordenados' })
  list(
    @Param('lessonId') lessonId: string,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.lessonService.readChapters(lessonId, uid, req.contextRole || '');
  }

  @AnyMember()
  @Post()
  @ApiOperation({ summary: 'Agregar un capítulo al final' })
  create(
    @Param('lessonId') lessonId: string,
    @Body() body: CreateChapterDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chapterService.create(lessonId, body, uid, req.contextRole || '');
  }

  @AnyMember()
  @Patch('reorder')
  @ApiOperation({ summary: 'Reordenar los capítulos' })
  async reorder(
    @Param('lessonId') lessonId: string,
    @Body() body: ReorderChaptersDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.chapterService.reorder(lessonId, body.uids, uid, req.contextRole || '');
    return { success: true };
  }

  @AnyMember()
  @Get(':uid')
  @ApiOperation({ summary: 'Un capítulo con su navegación anterior/siguiente' })
  read(
    @Param() params: ChapterParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.lessonService.readChapter(
      params.lessonId,
      params.uid,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Post(':uid/complete')
  @ApiOperation({ summary: 'Marcar el capítulo como completado' })
  complete(
    @Param() params: ChapterParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chapterService.complete(
      params.lessonId,
      params.uid,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Put(':uid/checks/:blockId')
  @ApiOperation({ summary: 'Marcar una casilla de la lista de práctica' })
  check(
    @Param() params: ChapterCheckParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chapterService.check(
      params.lessonId,
      params.uid,
      params.blockId,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Delete(':uid/checks/:blockId')
  @ApiOperation({ summary: 'Desmarcar una casilla de la lista de práctica' })
  uncheck(
    @Param() params: ChapterCheckParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chapterService.uncheck(
      params.lessonId,
      params.uid,
      params.blockId,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Put(':uid')
  @ApiOperation({ summary: 'Actualizar un capítulo' })
  update(
    @Param() params: ChapterParamsDto,
    @Body() body: UpdateChapterDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.chapterService.update(
      params.lessonId,
      params.uid,
      body,
      uid,
      req.contextRole || '',
    );
  }

  @AnyMember()
  @Delete(':uid')
  @ApiOperation({ summary: 'Desactivar un capítulo y recompactar la secuencia' })
  async remove(
    @Param() params: ChapterParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.chapterService.deactivate(
      params.lessonId,
      params.uid,
      uid,
      req.contextRole || '',
    );
    return { success: true };
  }
}
