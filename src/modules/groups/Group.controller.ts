import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  UseGuards,
  Body,
  Param,
  Query,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from 'src/decorators/currentUser';
import { GroupService } from './Group.service';
import { AuthGuard } from 'src/guards/jwt.guard';
import {
  GroupParamsDto,
  GetGroupsDto,
  CreateGroupDto,
  UpdateGroupDto,
  AddStudentDto,
  DeleteStudentDto,
  UpdateStudentsDto,
  ChangeProfesorDto,
} from './Group.dto';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { FeatureGuard } from 'src/guards/feature.guard';
import { RequireFeature } from 'src/decorators/feature.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import type { ActiveInstitution, AuthenticatedRequest } from 'src/interface/jwtPayload';
import { AnyMember, RequirePermission, can } from 'src/permissions/permissions';

@ApiTags('groups')
@UseGuards(AuthGuard, TenantGuard)
@Controller('groups')
export class GroupController {
  constructor(private readonly groupService: GroupService) {}

  @Post('create')
  @UseGuards(ContextRoleGuard, FeatureGuard)
  @RequirePermission('groups.manage')
  @RequireFeature('groups_create')
  @ApiOperation({ summary: 'Crear grupo' })
  async create(
    @Body() body: CreateGroupDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.groupService.createGroupUseCase({
      ...body,
      institutionId: institution.uid,
      maxGroups: institution.subscriptionPlan.maxGroups,
    });
  }

  @AnyMember()
  @Get('get')
  @ApiOperation({ summary: 'Obtener todos los grupos' })
  async getAll(@Query() query: GetGroupsDto) {
    return this.groupService.getAll(query);
  }

  @AnyMember()
  @Get('mine')
  @ApiOperation({ summary: 'Grupos del usuario autenticado' })
  async getMine(
    @CurrentUser('uid') uid: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.groupService.getMyGroups(uid, institution.uid);
  }

  @AnyMember()
  @Get('get/:uid')
  @ApiOperation({ summary: 'Obtener grupo por UID' })
  async getById(
    @Param() params: GroupParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.getById(params.uid, uid, req.contextRole || '');
  }

  @AnyMember()
  @Put('update/:uid')
  @ApiOperation({ summary: 'Actualizar grupo' })
  async update(
    @Param() params: GroupParamsDto,
    @Body() body: UpdateGroupDto,
    @CurrentUser('uid') uid: string,
    @Institution() institution: ActiveInstitution,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.updateGroupUseCase({
      groupId: params.uid,
      institutionId: institution.uid,
      uid,
      contextRole: req.contextRole || '',
      data: {
        name: body.name,
        description: body.description,
        rules: body.rules,
        coverPhotoId: body.coverPhotoId,
        acceptsExternalInvites: body.acceptsExternalInvites,
      },
    });
  }

  @Delete('delete/:uid')
  @UseGuards(ContextRoleGuard)
  @RequirePermission('groups.manage')
  @ApiOperation({ summary: 'Eliminar grupo' })
  async delete(@Param() params: GroupParamsDto) {
    await this.groupService.deleteGroup(params.uid);
    return { success: true };
  }

  @Patch('change-profesor/:uid')
  @UseGuards(ContextRoleGuard)
  @RequirePermission('groups.manage')
  @ApiOperation({ summary: 'Cambiar el profesor asignado al grupo' })
  async changeProfesor(
    @Param() params: GroupParamsDto,
    @Body() body: ChangeProfesorDto,
    @Institution() institution: ActiveInstitution,
    @CurrentUser('uid') uid: string,
  ) {
    return this.groupService.changeProfesor({
      groupId: params.uid,
      newProfesorId: body.newProfesorId,
      institutionId: institution.uid,
      actorId: uid,
    });
  }

  @AnyMember()
  @Post('student/add')
  @ApiOperation({ summary: 'Agregar estudiante a grupo(s)' })
  async addStudent(
    @CurrentUser('uid') uid: string,
    @Body() body: AddStudentDto,
    @Institution() institution: ActiveInstitution,
    @Req() req: AuthenticatedRequest,
  ) {
    const targetUserId = body.userId ?? uid;
    if (targetUserId !== uid && !can(req.contextRole, 'groups.edit')) {
      throw new ForbiddenException('Solo un director o un docente puede agregar a otra persona a un grupo');
    }
    // Unirse uno mismo solo en quyca-platform: en una institución, al
    // estudiante lo agrega el director o el docente (AB#543).
    if (targetUserId === uid && !can(req.contextRole, 'groups.join')) {
      throw new ForbiddenException('En esta institución, al grupo te agrega el director o tu docente');
    }
    return this.groupService.addStudentToGroups({
      userId: targetUserId,
      groupIds: body.groupIds,
      institutionId: institution.uid,
      ...(targetUserId !== uid && {
        addedBy: { uid, contextRole: req.contextRole || '' },
      }),
    });
  }

  // ─── PANEL DE CONTROL ─────────────────────────────────────────────────────
  // Las dos rutas que `/dashboard/panel-control` llamaba desde siempre y que no
  // existían: la pantalla daba 404 para los seis roles.
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.12.
  //
  // Van con dos segmentos y sufijo literal, así que no compiten con 'get/:uid'
  // ni con 'student/get/:groupId'. Sin ContextRoleGuard a propósito: quien
  // decide es `assertCanViewGroup`, el segundo eje de aislamiento --gestión, o
  // miembro del grupo-- y responde 404, no 403.

  @AnyMember()
  @Get(':groupId/stats')
  @UseGuards(FeatureGuard)
  @RequireFeature('analytics')
  @ApiOperation({ summary: 'Ficha y contadores del grupo, para el panel de control' })
  async getStats(
    @Param('groupId') groupId: string,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.getGroupStats(groupId, uid, req.contextRole || '');
  }

  @AnyMember()
  @Get(':groupId/members')
  @ApiOperation({ summary: 'Estudiantes del grupo, paginados' })
  async getMembers(
    @Param('groupId') groupId: string,
    @Query() query: GetGroupsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.getGroupMembers(
      groupId,
      uid,
      req.contextRole || '',
      query,
    );
  }

  @AnyMember()
  @Get('student/get/:groupId')
  @ApiOperation({ summary: 'Obtener estudiantes de un grupo' })
  async getAllStudents(
    @Param('groupId') groupId: string,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.getAllStudentsByGroup(groupId, uid, req.contextRole || '');
  }

  @AnyMember()
  @Delete('student/delete/:groupId')
  @ApiOperation({ summary: 'Eliminar un estudiante del grupo' })
  async deleteStudent(
    @Param('groupId') groupId: string,
    @Body() body: DeleteStudentDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.groupService.deleteOneStudentByGroup({
      groupId,
      userId: body.userId,
      uid,
      contextRole: req.contextRole || '',
    });
    return { success: true };
  }

  @Delete('student/deleteAll/:groupId')
  @UseGuards(ContextRoleGuard)
  @RequirePermission('groups.manage')
  @ApiOperation({ summary: 'Eliminar todos los estudiantes del grupo' })
  async deleteAllStudents(@Param('groupId') groupId: string, @CurrentUser('uid') uid: string) {
    await this.groupService.deleteStudentsByGroup(groupId, uid);
    return { success: true };
  }

  @AnyMember()
  @Put('student/update/:groupId')
  @ApiOperation({ summary: 'Actualizar lista de estudiantes del grupo' })
  async updateStudents(
    @Param('groupId') groupId: string,
    @Body() body: UpdateStudentsDto,
    @Institution() institution: ActiveInstitution,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.groupService.updateStudentsByGroup({
      groupId,
      users: body.users,
      institutionId: institution.uid,
      uid,
      contextRole: req.contextRole || '',
    });
  }
}
