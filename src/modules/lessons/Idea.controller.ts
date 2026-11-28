import { Controller, Get, Post, Put, Patch, Delete, Body, Param, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { AnyMember } from 'src/permissions/permissions';
import { IdeaService } from './Idea.service';
import { ChapterParamsDto } from './Chapter.dto';
import { CreateIdeaDto, IdeaParamsDto, UpdateIdeaDto } from './Idea.dto';

@ApiTags('lessons')
@UseGuards(AuthGuard, TenantGuard)
@Controller('lessons/:lessonId/chapters/:uid/ideas')
export class IdeaController {
  constructor(private readonly ideas: IdeaService) {}

  @AnyMember()
  @Get()
  @ApiOperation({ summary: 'Ideas de la clase en un capítulo' })
  list(@Param() p: ChapterParamsDto, @CurrentUser('uid') uid: string, @Req() req: AuthenticatedRequest) {
    return this.ideas.list(p.lessonId, p.uid, uid, req.contextRole || '');
  }

  @AnyMember()
  @Post()
  @ApiOperation({ summary: 'Publicar una idea' })
  create(
    @Param() p: ChapterParamsDto,
    @Body() body: CreateIdeaDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ideas.create(p.lessonId, p.uid, body, uid, req.contextRole || '');
  }

  @AnyMember()
  @Patch(':ideaUid')
  @ApiOperation({ summary: 'Editar una idea propia durante las primeras 24 horas' })
  update(
    @Param() p: IdeaParamsDto,
    @Body() body: UpdateIdeaDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ideas.update(p.lessonId, p.uid, p.ideaUid, body, uid, req.contextRole || '');
  }

  @AnyMember()
  @Delete(':ideaUid')
  @ApiOperation({ summary: 'Borrar una idea (su autor, o quien edita la lección)' })
  async remove(@Param() p: IdeaParamsDto, @CurrentUser('uid') uid: string, @Req() req: AuthenticatedRequest) {
    await this.ideas.remove(p.lessonId, p.uid, p.ideaUid, uid, req.contextRole || '');
    return { success: true };
  }

  @AnyMember()
  @Put(':ideaUid/heart')
  @ApiOperation({ summary: 'Dar corazón a una idea (idempotente)' })
  async heart(@Param() p: IdeaParamsDto, @CurrentUser('uid') uid: string, @Req() req: AuthenticatedRequest) {
    await this.ideas.heart(p.lessonId, p.uid, p.ideaUid, uid, req.contextRole || '');
    return { success: true };
  }

  @AnyMember()
  @Delete(':ideaUid/heart')
  @ApiOperation({ summary: 'Quitar el corazón (idempotente)' })
  async unheart(@Param() p: IdeaParamsDto, @CurrentUser('uid') uid: string, @Req() req: AuthenticatedRequest) {
    await this.ideas.unheart(p.lessonId, p.uid, p.ideaUid, uid, req.contextRole || '');
    return { success: true };
  }
}
