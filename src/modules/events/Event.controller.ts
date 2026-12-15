import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  HttpCode,
  HttpStatus,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  UseGuards,
  Req,
  Res,
  BadRequestException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import type {
  ActiveInstitution,
  ActorContext,
  AuthenticatedRequest,
} from 'src/interface/jwtPayload';
import { CurrentUser } from 'src/decorators/currentUser';
import { wallTimeToUtc } from 'src/utils/institutionTime';

/** Quien actúa, para las reglas de dueño del servicio. */
const actorOf = (req: AuthenticatedRequest): ActorContext => ({
  uid: req.user.uid,
  contextRole: req.contextRole || '',
});
import { EventService } from './Event.service';
import { normalizeLocation } from './event-rules';
import {
  CreateEventDto,
  UpdateEventDto,
  UpdateEventStatusDto,
  UpdateEventProductsDto,
  SetDraftParticipantsDto,
  SetGroupProductsDto,
  CancelEventDto,
  SearchGroupsDto,
  AddEventPhotoDto,
  UpdateEventPhotoDto,
  SendInvitationDto,
  RespondInvitationDto,
  GetEventsDto,
  MineEventsDto,
  EventCalendarRangeDto,
  EventParamsDto,
  EventPhotoParamsDto,
  EventGroupParamsDto,
  InvitationParamsDto,
} from './Event.dto';
import { AnyMember, Public, RequirePermission } from 'src/permissions/permissions';
import { FeatureGuard } from 'src/guards/feature.guard';
import { RequireFeature } from 'src/decorators/feature.decorator';

@ApiTags('events')
@Controller('events')
export class EventController {
  constructor(private readonly eventService: EventService) {}

  // ─── CREATE ───────────────────────────────────────────────────────────────

  @Post('create')
  @ApiOperation({ summary: 'Crear un evento' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard)
  @RequirePermission('events.propose')
  @RequireFeature('events_create')
  async create(
    @Body() body: CreateEventDto,
    @Institution()
    institution: ActiveInstitution,
    @CurrentUser('uid') uid: string,
  ) {
    const place = normalizeLocation(body, body.draft);
    // El DTO pide locationKind salvo en un borrador; esto cubre ese caso.
    if (!body.draft && !place.locationKind) {
      throw new BadRequestException('locationKind is required');
    }
    return this.eventService.createEventUseCase({
      event: {
        name: body.name,
        description: body.description,
        eventType: body.eventType,
        startDate: body.startDate
          ? wallTimeToUtc(body.startDate, institution.timezone)
          : undefined,
        endDate: body.endDate
          ? wallTimeToUtc(body.endDate, institution.timezone)
          : undefined,
        ...place,
        // Del JWT: con el body cualquiera se hacía pasar por creador.
        createdById: uid,
        institutionId: institution.uid,
      },
      draft: body.draft,
      groupIds: body.groupIds,
      productIds: body.productIds,
      coverPhoto: body.coverPhoto,
    });
  }

  // ─── READ ─────────────────────────────────────────────────────────────────

  @Get('getAll')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Obtener todos los eventos paginados (admin)' })
  @RequirePermission('events.review')
  async getAll(@Query() query: GetEventsDto) {
    return this.eventService.getAll(query);
  }

  @Public()
  @Get('upcoming')
  @ApiOperation({ summary: 'Obtener eventos próximos aprobados (público)' })
  async getUpcoming(@Query() query: GetEventsDto) {
    return this.eventService.getUpcoming(query);
  }

  @Public()
  @Get('past')
  @ApiOperation({ summary: 'Obtener eventos pasados completados (público)' })
  async getPast(@Query() query: GetEventsDto) {
    return this.eventService.getPast(query);
  }

  @Public()
  @Get('home')
  @ApiOperation({
    summary: 'Obtener eventos próximos para la página de inicio (público)',
  })
  async getHome(@Query() query: GetEventsDto) {
    return this.eventService.getHome(query);
  }

  @AnyMember()
  @Get('calendar')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({
    summary:
      'Eventos del calendario: propios de la institución activa y públicos de otras',
  })
  async getCalendar(
    @Query() query: EventCalendarRangeDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.eventService.getCalendar({
      from: query.from,
      to: query.to,
      institutionId: institution.uid,
    });
  }

  @AnyMember()
  @Get('mine')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({
    summary: 'Mis eventos: los que creé y aquellos donde participa un grupo mío',
  })
  async getMine(@Query() query: MineEventsDto, @CurrentUser('uid') uid: string) {
    return this.eventService.getMine({
      uid,
      status: query.status,
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 8,
    });
  }

  @Public()
  @Get('getByGroup/:uid')
  @ApiOperation({ summary: 'Obtener eventos de un grupo específico (público)' })
  async getByGroup(
    @Param('uid', new ParseUUIDPipe()) groupId: string,
    @Query() query: GetEventsDto,
  ) {
    return this.eventService.getByGroup(groupId, query);
  }

  @Public()
  @Get('author/:uid')
  @ApiOperation({ summary: 'Eventos en los que participó un autor' })
  async getByAuthor(@Param('uid', new ParseUUIDPipe()) authorId: string) {
    return this.eventService.getByAuthor(authorId);
  }

  @AnyMember()
  @Get('group/:uid')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({
    summary: 'Eventos del grupo, acotados a la institución activa',
  })
  async getByGroupPrivate(
    @Param('uid', new ParseUUIDPipe()) groupId: string,
    @Query() query: GetEventsDto,
  ) {
    return this.eventService.getByGroupPrivate(groupId, query);
  }

  @Get('groups/search')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Buscar grupos para invitar a un evento: de mi institución o de otras',
  })
  @RequirePermission('events.propose')
  async searchGroups(
    @Query() query: SearchGroupsDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.eventService.searchGroups({
      scope: query.scope,
      q: query.q,
      city: query.city,
      institutionId: query.institutionId,
      page: query.page,
      activeInstitutionId: institution.uid,
    });
  }

  @Get('available-products/:groupId')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Obtener obras APPROVED del grupo disponibles para un evento',
  })
  @RequirePermission('events.propose')
  async getAvailableProducts(
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
  ) {
    return this.eventService.getAvailableProducts(groupId);
  }

  @Get(':uid/invitations')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Invitaciones del evento y su estado, para el organizador',
  })
  @RequirePermission('events.propose')
  async getEventInvitations(
    @Param() params: EventParamsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.getEventInvitations(params.uid, actorOf(req));
  }

  @Get('invitations/pending')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Ver invitaciones pendientes del profesor autenticado',
  })
  @RequirePermission('events.propose')
  async getPendingInvitations(@CurrentUser('uid') uid: string) {
    return this.eventService.getPendingInvitations(uid);
  }

  // Solo eventos publicados: antes entregaba sin sesión los pendientes y
  // rechazados de cualquier institución. La edición usa `manage/:uid`.
  @Public()
  @Get('get/:uid')
  @ApiOperation({ summary: 'Obtener detalle de un evento publicado (público)' })
  async getById(@Param() params: EventParamsDto) {
    return this.eventService.getById(params.uid, 'public');
  }

  @AnyMember()
  @Get(':uid/history')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Historial de estados de un evento de la institución activa' })
  async getHistory(@Param() params: EventParamsDto) {
    return this.eventService.getHistory(params.uid);
  }

  @Get(':uid/preview')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Vista previa del evento como lo ve el público (creador)' })
  @RequirePermission('events.propose')
  async getPreview(@Param() params: EventParamsDto, @Req() req: AuthenticatedRequest) {
    return this.eventService.getPreview(params.uid, actorOf(req));
  }

  @Public()
  @Get(':uid/calendar.ics')
  @ApiOperation({ summary: 'Archivo .ics de un evento publicado (público)' })
  async getIcs(
    @Param() params: EventParamsDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.sendIcs(res, await this.eventService.getIcs(params.uid));
  }

  @AnyMember()
  @Get(':uid/manage/calendar.ics')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Archivo .ics de un evento sin publicar (creador o docente participante)' })
  async getManageIcs(
    @Param() params: EventParamsDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.sendIcs(res, await this.eventService.getIcs(params.uid, actorOf(req)));
  }

  private sendIcs(res: Response, ics: { fileName: string; body: string }) {
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${ics.fileName}"`,
    });
    return ics.body;
  }

  @Get('manage/:uid')
  @ApiOperation({ summary: 'Detalle de un evento de la institución activa, en cualquier estado' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.propose')
  async getForManage(
    @Param() params: EventParamsDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.eventService.getById(params.uid, 'manage', uid);
  }

  // ─── UPDATE ───────────────────────────────────────────────────────────────

  @Put('update/:uid')
  @ApiOperation({
    summary: 'Editar info general del evento (vuelve a PENDING)',
  })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.propose')
  async update(
    @Param() params: EventParamsDto,
    @Body() body: UpdateEventDto,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.eventService.updateEventUseCase(
      {
        eventId: params.uid,
        data: {
          name: body.name,
          description: body.description,
          eventType: body.eventType,
          startDate: body.startDate
            ? wallTimeToUtc(body.startDate, institution.timezone)
            : undefined,
          endDate: body.endDate
            ? wallTimeToUtc(body.endDate, institution.timezone)
            : undefined,
          // Parcial: el borrador lo admite; un evento enviado lo valida el service.
          ...normalizeLocation(body, true),
        },
      },
      actorOf(req),
    );
  }

  @Patch('status/:uid')
  @ApiOperation({ summary: 'Cambiar el status de un evento (admin)' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.review')
  async updateStatus(
    @Param('uid', new ParseUUIDPipe()) uid: string,
    @Body() dto: UpdateEventStatusDto,
    @CurrentUser('uid') actorId: string,
  ) {
    return this.eventService.updateStatus({
      uid,
      status: dto.status,
      feedback: dto.feedback,
      actorId,
    });
  }

  @Patch('deactivate/:uid')
  @ApiOperation({ summary: 'Desactivar un evento (soft delete, admin)' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.review')
  async deactivate(
    @Param('uid', new ParseUUIDPipe()) uid: string,
    @CurrentUser('uid') actorId: string,
  ) {
    return this.eventService.deactivate(uid, actorId);
  }

  // ─── PRODUCTS DEL EVENTO ──────────────────────────────────────────────────

  @Put(':uid/products')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Actualizar obras del grupo en el evento (vuelve a PENDING)',
  })
  @RequirePermission('events.propose')
  async updateProducts(
    @Param() params: EventParamsDto,
    @Body() body: UpdateEventProductsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.updateEventProducts(
      {
        eventId: params.uid,
        productIds: body.productIds,
        requestingGroupId: body.groupId,
      },
      actorOf(req),
    );
  }

  @Put(':uid/draft-participants')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Reemplazar grupos y obras de un borrador (solo su creador)' })
  @RequirePermission('events.propose')
  async setDraftParticipants(
    @Param() params: EventParamsDto,
    @Body() body: SetDraftParticipantsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.setDraftParticipants(params.uid, body.groupIds, body.productIds, actorOf(req));
  }

  @Put(':uid/groups/:groupId/products')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Reemplazar las obras de un grupo en el evento (su docente, o el creador si entró directo)',
  })
  @RequirePermission('events.propose')
  async setGroupProducts(
    @Param() params: EventGroupParamsDto,
    @Body() body: SetGroupProductsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.updateGroupProducts(
      params.uid,
      params.groupId,
      body.productIds,
      actorOf(req),
    );
  }

  // ─── CICLO DEL EVENTO (organizador) ───────────────────────────────────────

  @Post(':uid/submit')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Enviar un borrador a revisión (creador)' })
  @RequirePermission('events.propose')
  async submit(@Param() params: EventParamsDto, @Req() req: AuthenticatedRequest) {
    return this.eventService.submitDraft(params.uid, actorOf(req));
  }

  @Post(':uid/cancel')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Cancelar el evento desde el organizador (creador)' })
  @RequirePermission('events.propose')
  async cancel(
    @Param() params: EventParamsDto,
    @Body() body: CancelEventDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.cancelByOrganizer(params.uid, body.reason, actorOf(req));
  }

  @Post(':uid/venue-request/withdraw')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Retirar la solicitud al espacio (creador, desde AWAITING_VENUE)' })
  @RequirePermission('events.propose')
  async withdrawVenueRequest(@Param() params: EventParamsDto, @Req() req: AuthenticatedRequest) {
    return this.eventService.withdrawVenueRequest(params.uid, actorOf(req));
  }

  @Post(':uid/duplicate')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard)
  @ApiOperation({ summary: 'Duplicar un evento como borrador nuevo (creador)' })
  @RequirePermission('events.propose')
  @RequireFeature('events_create')
  async duplicate(@Param() params: EventParamsDto, @Req() req: AuthenticatedRequest) {
    return this.eventService.duplicate(params.uid, actorOf(req));
  }

  @Delete(':uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Eliminar un borrador o un evento rechazado (creador)' })
  @RequirePermission('events.propose')
  async remove(@Param() params: EventParamsDto, @Req() req: AuthenticatedRequest) {
    return this.eventService.remove(params.uid, actorOf(req));
  }

  // ─── FOTOS DEL EVENTO ─────────────────────────────────────────────────────

  @Post(':uid/photos')
  @ApiOperation({
    summary:
      'Agregar foto al evento (HERO/PROMO: director · MEMORY: participante)',
  })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.propose')
  async addPhoto(
    @Param() params: EventParamsDto,
    @Body() body: AddEventPhotoDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.addPhoto(
      { eventId: params.uid, images: body.images },
      actorOf(req),
    );
  }

  @Delete(':uid/photos/:photoId')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Eliminar una foto del evento' })
  @RequirePermission('events.propose')
  async removePhoto(
    @Param() params: EventPhotoParamsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.removePhoto(
      params.uid,
      params.photoId,
      actorOf(req),
    );
  }

  @Patch(':uid/photos/:photoId')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({ summary: 'Cambiar el tipo de una foto del evento (creador)' })
  @RequirePermission('events.propose')
  async updatePhotoType(
    @Param() params: EventPhotoParamsDto,
    @Body() body: UpdateEventPhotoDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.updatePhotoType(
      params.uid,
      params.photoId,
      body.photoType,
      actorOf(req),
    );
  }

  // ─── INVITACIONES ─────────────────────────────────────────────────────────

  @Post(':uid/invite')
  @ApiOperation({ summary: 'Enviar invitación a un grupo (director)' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.propose')
  async sendInvitation(
    @Param() params: EventParamsDto,
    @Body() body: SendInvitationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.sendInvitation(
      params.uid,
      body.groupId,
      actorOf(req),
    );
  }

  @Patch('invitations/:uid/respond')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Aceptar o rechazar una invitación (profesor invitado)',
  })
  @RequirePermission('events.respond')
  async respondInvitation(
    @Param() params: InvitationParamsDto,
    @Body() dto: RespondInvitationDto,
    @CurrentUser('uid') actorId: string,
  ) {
    return this.eventService.respondInvitation({
      invitationId: params.uid,
      status: dto.status,
      productIds: dto.productIds,
      actorId,
    });
  }

  @Post(':uid/invitations/:groupId/remind')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Recordar una invitación pendiente, una vez por día (creador)',
  })
  @RequirePermission('events.propose')
  async remindInvitation(
    @Param() params: EventGroupParamsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.remindInvitation(params.uid, params.groupId, actorOf(req));
  }

  @Delete(':uid/invite/:groupId')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Revocar invitación de un grupo (director)',
  })
  @RequirePermission('events.propose')
  async revokeInvitation(
    @Param() params: EventGroupParamsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.revokeInvitation(
      params.uid,
      params.groupId,
      actorOf(req),
    );
  }

  @Delete(':uid/groups/:groupId')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @ApiOperation({
    summary: 'Quitar un grupo del evento directamente (director)',
  })
  @RequirePermission('events.propose')
  async removeGroup(
    @Param() params: EventGroupParamsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.eventService.removeGroupFromEvent(
      params.uid,
      params.groupId,
      actorOf(req),
    );
  }
}
