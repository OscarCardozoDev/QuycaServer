import {
  Controller, Post, Get, Patch, Delete, Body, Param, Query, UseGuards, Req, ForbiddenException,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { InstitutionService } from './Institution.service';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import type { ActiveInstitution, AuthenticatedRequest } from 'src/interface/jwtPayload';
import {
  CreateInstitutionDto, UpdateInstitutionDto, SlugAvailableDto,
  CreateInvitationDto, RespondInvitationDto, ChangePlanDto, ChangeMemberRoleDto, TransferDirectorDto,
} from './Institution.dto';
import {
  AnySession,
  invitableRoles,
  Public,
  RequirePermission,
  type InvitableRole,
} from 'src/permissions/permissions';

@ApiTags('institutions')
@Controller()
export class InstitutionController {
  constructor(private readonly institutionService: InstitutionService) {}

  // 3 cada hora: es público y sin auth, y una institución se registra una
  // vez en la vida. Contado por AccountThrottlerGuard vía `body.email`
  // (CreateInstitutionDto usa ese nombre, no `mail`).
  @Throttle({ default: { limit: 3, ttl: 3_600_000 } })
  @Public()
  @Post('institutions')
  @ApiOperation({ summary: 'Registrar nueva institución (público)' })
  async create(@Body() dto: CreateInstitutionDto) {
    return this.institutionService.createInstitution(dto);
  }

  // Declarada antes de 'institutions/:slug': si no, `slug-available` matchea como slug.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Public()
  @Get('institutions/slug-available')
  @ApiOperation({ summary: '¿Está libre la dirección en Quyca? (público)' })
  async slugAvailable(@Query() { slug }: SlugAvailableDto) {
    return this.institutionService.slugAvailable(slug);
  }

  // Antes de 'institutions/:slug' para que `venue-step` no matchee como slug.
  @Get('institutions/venue-step')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('institution.edit')
  @ApiOperation({ summary: 'Datos del paso del espacio del onboarding' })
  async getVenueStep(@Institution() institution: ActiveInstitution) {
    return this.institutionService.getVenueStep(institution.uid);
  }

  @Delete('institutions/venue-step')
  @HttpCode(204)
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('institution.edit')
  @ApiOperation({ summary: 'Saltar el paso del espacio ("Hacerlo después")' })
  async skipVenueStep(@Institution() institution: ActiveInstitution) {
    await this.institutionService.skipVenueStep(institution.uid);
  }

  @AnySession()
  @Get('institutions/:slug')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Obtener institución por slug' })
  async getBySlug(@Param('slug') slug: string, @Req() req: AuthenticatedRequest) {
    return this.institutionService.getBySlug(slug, req.user.uid);
  }

  @Patch('institutions/:id')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('institution.edit')
  @ApiOperation({ summary: 'Actualizar datos de institución' })
  async update(
    @Param('id') _id: string,
    @Body() dto: UpdateInstitutionDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.institutionService.update(institution.uid, {
      name: dto.name,
      city: dto.city,
      semesterEndDate: dto.semesterEndDate ? new Date(dto.semesterEndDate) : undefined,
    });
  }

  @AnySession()
  @Delete('institutions/:id/membership')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Salir de una institución (el propio usuario)' })
  async leave(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    // Sin TenantGuard a propósito: se sale de una institución cualquiera de las
    // propias, no necesariamente de la activa. Quién sale lo dice el JWT, así
    // que el `:id` sólo elige la membresía, nunca autoriza.
    return this.institutionService.leaveInstitution(req.user.uid, id);
  }

  @Patch('institutions/:id/plan')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('institution.plan')
  @ApiOperation({ summary: 'Elegir o cambiar el plan de la institución' })
  async changePlan(
    @Param('id') id: string,
    @Body() dto: ChangePlanDto,
    @Institution() institution: ActiveInstitution,
  ) {
    // El `:id` NO autoriza: la institución la resuelve el TenantGuard desde el
    // header X-Institution-Slug. Se valida que coincidan para que el parámetro
    // no sugiera un control que no existe.
    if (id !== institution.uid) {
      throw new ForbiddenException('El id no corresponde a la institución activa');
    }
    return this.institutionService.changePlan(institution.uid, dto.planSlug ?? null);
  }

  // 30 cada hora: autenticado, el director invita en tanda (ej. toda una
  // clase al arrancar el semestre).
  @Throttle({ default: { limit: 30, ttl: 3_600_000 } })
  @Post('institutions/:id/invitations')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.invite')
  @ApiOperation({ summary: 'Enviar invitación a un rol que admite la institución' })
  async createInvitation(
    @Param('id') _id: string,
    @Body() dto: CreateInvitationDto,
    @Institution() institution: ActiveInstitution,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.institutionService.createInvitation({
      institutionId: institution.uid,
      institutionType: institution.type,
      contextRole: req.contextRole ?? '',
      toEmail: dto.toEmail,
      targetRole: dto.targetRole,
    });
  }

  @Patch('institutions/:id/members/:uid/role')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.roles')
  @ApiOperation({ summary: 'Cambiar el rol de un miembro' })
  changeMemberRole(
    @Param('id') id: string,
    @Param('uid') uid: string,
    @Body() dto: ChangeMemberRoleDto,
    @Institution() institution: ActiveInstitution,
  ) {
    if (id !== institution.uid) {
      throw new ForbiddenException('El id no corresponde a la institución activa');
    }
    return this.institutionService.changeMemberRole({
      institutionId: institution.uid,
      institutionType: institution.type,
      userId: uid,
      role: dto.role,
    });
  }

  @Post('institutions/:id/director/transfer')
  @HttpCode(200)
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.roles')
  @ApiOperation({ summary: 'Traspasar la dirección a un subdirector' })
  transferDirector(
    @Param('id') id: string,
    @Body() dto: TransferDirectorDto,
    @Institution() institution: ActiveInstitution,
    @Req() req: AuthenticatedRequest,
  ) {
    if (id !== institution.uid) {
      throw new ForbiddenException('El id no corresponde a la institución activa');
    }
    return this.institutionService.transferDirector({
      institutionId: institution.uid,
      directorId: req.user.uid,
      userId: dto.userId,
    });
  }

  @Get('institutions/:id/invitations/roles')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.invite')
  @ApiOperation({ summary: 'Roles que la sesión puede invitar en la institución activa' })
  getInvitableRoles(
    @Param('id') _id: string,
    @Institution() institution: ActiveInstitution,
    @Req() req: AuthenticatedRequest,
  ): InvitableRole[] {
    return invitableRoles(institution.type, req.contextRole);
  }

  @Get('institutions/:id/invitations')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.invitations.view')
  @ApiOperation({ summary: 'Listar invitaciones de la institución' })
  async getInvitations(
    @Param('id') _id: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.institutionService.getInvitations(institution.uid);
  }

  /**
   * Las invitaciones que le llegaron al usuario autenticado.
   *
   * ⚠️ SIN TenantGuard, y no es un olvido. La invitación viene de una
   * institución donde el usuario todavía NO es miembro; el TenantGuard resuelve
   * el X-Institution-Slug y exige membresía activa, así que agregarlo devolvería
   * 403 justo en el caso que este endpoint existe para resolver. Además el
   * usuario puede tener invitaciones de varias instituciones a la vez: no hay
   * un tenant único que poner en el header. El aislamiento acá lo da el filtro
   * por correo del usuario (ver InstitutionService.getMyInvitations), no el
   * tenant. No le agregues TenantGuard.
   *
   * ⚠️ Va declarada ANTES que 'invitations/:token': Nest resuelve las rutas en
   * orden de declaración y 'mine' matchearía como token si se invierte.
   */
  @AnySession()
  @Get('invitations/mine')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Listar las invitaciones vigentes del usuario autenticado' })
  async getMyInvitations(@Req() req: AuthenticatedRequest) {
    return this.institutionService.getMyInvitations(req.user.uid);
  }

  @AnySession()
  @Get('invitations/:token')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Obtener detalles de invitación por token' })
  async getInvitation(@Param('token') token: string, @Req() req: AuthenticatedRequest) {
    return this.institutionService.getInvitationByToken(token, req.user.uid);
  }

  @AnySession()
  @Post('invitations/:token/respond')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Aceptar o rechazar invitación' })
  async respond(
    @Param('token') token: string,
    @Body() dto: RespondInvitationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.institutionService.respondToInvitation({
      token,
      userId: req.user.uid,
      accept: dto.accept,
    });
  }
}
