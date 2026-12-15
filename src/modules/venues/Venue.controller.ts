import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { FeatureGuard } from 'src/guards/feature.guard';
import { RequireFeature } from 'src/decorators/feature.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import { CurrentUser } from 'src/decorators/currentUser';
import type { ActiveInstitution } from 'src/interface/jwtPayload';
import { AnySession, Public, RequirePermission } from 'src/permissions/permissions';
import { wallTimeToUtc } from 'src/utils/institutionTime';
import { VenueService } from './Venue.service';
import { VenueBookingService } from './Venue-booking.service';
import {
  AddVenuePhotoDto,
  BookableVenueDto,
  CreateVenueBlockDto,
  CreateVenueBookingDto,
  CreateVenueDto,
  ListVenueBookingsDto,
  ListVenuesDto,
  PublishVenueDto,
  RespondVenueBookingDto,
  SetScheduleDto,
  UpdateVenueDto,
  VenueAvailabilityDto,
  VenueBlockParamsDto,
  VenueDirectoryDto,
  VenueEventsDto,
  VenueForEventDto,
  VenueIdParamDto,
  VenuePhotoParamsDto,
  VenueSlugParamDto,
} from './Venue.dto';

/** Gestión del espacio: sesión, institución activa, permiso y plan. */
const Manage = () =>
  applyDecorators(
    UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard),
    RequirePermission('venues.manage'),
    RequireFeature('venues'),
  );

/** Responder solicitudes: sesión, institución activa, permiso y plan. */
const Review = () =>
  applyDecorators(
    UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard),
    RequirePermission('venues.bookings.review'),
    RequireFeature('venues'),
  );

@ApiTags('venues')
@Controller('venues')
export class VenueController {
  constructor(
    private readonly venues: VenueService,
    private readonly bookings: VenueBookingService,
  ) {}

  // Las rutas fijas van antes de `:slug`: Nest resuelve en orden de declaración.

  @Manage()
  @Get('mine')
  @ApiOperation({ summary: 'Espacios de la institución activa' })
  mine() {
    return this.venues.mine();
  }

  @Manage()
  @Get('setup')
  @ApiOperation({ summary: '¿El Establecimiento tiene que terminar la ficha de su espacio?' })
  setup(@Institution() institution: ActiveInstitution) {
    return this.venues.setup(institution.type);
  }

  @Manage()
  @Get('manage/:id')
  @ApiOperation({ summary: 'Un espacio para editarlo, con lo que falta para publicar' })
  getForManage(@Param() { id }: VenueIdParamDto) {
    return this.venues.getForManage(id);
  }

  @Review()
  @Get('bookings')
  @ApiOperation({ summary: 'Solicitudes de los espacios de la institución' })
  listBookings(@Query() query: ListVenueBookingsDto) {
    return this.bookings.list(query);
  }

  @Review()
  @Get('calendar')
  @ApiOperation({ summary: 'Horario, bloqueos y solicitudes de los espacios' })
  calendar(@Query() query: VenueAvailabilityDto) {
    return this.bookings.calendar(query);
  }

  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('events.propose')
  @Get('for-event')
  @ApiOperation({ summary: 'Espacios libres y ocupados para la franja de un evento' })
  forEvent(@Query() q: VenueForEventDto, @Institution() institution: ActiveInstitution) {
    // Hora de pared en la zona de la institución activa (la del organizador).
    return this.venues.forEvent({
      city: q.city,
      startsAt: wallTimeToUtc(q.startsAt, institution.timezone),
      endsAt: wallTimeToUtc(q.endsAt, institution.timezone),
    });
  }

  @Review()
  @Patch('bookings/:id')
  @ApiOperation({ summary: 'Aceptar, rechazar o cancelar una solicitud' })
  respond(
    @Param() { id }: VenueIdParamDto,
    @Body() { decision, note }: RespondVenueBookingDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookings.respond({ bookingId: id, actorId: uid, decision, note });
  }

  @AnySession()
  @UseGuards(AuthGuard)
  @Post(':id/bookings')
  @ApiOperation({ summary: 'Solicitar un espacio' })
  requestBooking(
    @Param() { id }: VenueIdParamDto,
    @Body() data: CreateVenueBookingDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookings.create({ venueId: id, requesterId: uid, data });
  }

  @AnySession()
  @UseGuards(AuthGuard)
  @Get()
  @ApiOperation({ summary: 'Buscar espacios que reciben solicitudes' })
  search(@Query() query: ListVenuesDto) {
    return this.venues.search(query);
  }

  @Public()
  @Get('directory')
  @ApiOperation({ summary: 'Instituciones con espacios publicados (público)' })
  directory(@Query() { city }: VenueDirectoryDto) {
    return this.venues.directory(city);
  }

  @Manage()
  @Post()
  @ApiOperation({ summary: 'Crear un espacio en borrador' })
  create(@Body() data: CreateVenueDto, @Institution() institution: ActiveInstitution) {
    return this.venues.create({ institutionId: institution.uid, data });
  }

  @Manage()
  @Patch(':id')
  @ApiOperation({ summary: 'Editar un espacio' })
  update(@Param() { id }: VenueIdParamDto, @Body() data: UpdateVenueDto) {
    return this.venues.update({ venueId: id, data });
  }

  @Manage()
  @Patch(':id/publish')
  @ApiOperation({ summary: 'Publicar o despublicar' })
  publish(@Param() { id }: VenueIdParamDto, @Body() { isPublished }: PublishVenueDto) {
    return this.venues.setPublished(id, isPublished);
  }

  @Manage()
  @Patch(':id/bookable')
  @ApiOperation({ summary: 'Recibir o no solicitudes' })
  bookable(@Param() { id }: VenueIdParamDto, @Body() { isBookable }: BookableVenueDto) {
    return this.venues.setBookable(id, isBookable);
  }

  @Manage()
  @Put(':id/schedule')
  @ApiOperation({ summary: 'Reemplazar el horario semanal' })
  setSchedule(@Param() { id }: VenueIdParamDto, @Body() { slots }: SetScheduleDto) {
    return this.venues.setSchedule(id, slots);
  }

  @Manage()
  @Post(':id/blocks')
  @ApiOperation({ summary: 'Bloquear una franja' })
  addBlock(
    @Param() { id }: VenueIdParamDto,
    @Body() body: CreateVenueBlockDto,
    @Institution() institution: ActiveInstitution,
    @CurrentUser('uid') uid: string,
  ) {
    // Hora de pared en la zona de la institución dueña (la de la sesión).
    return this.venues.addBlock({
      institutionId: institution.uid,
      venueId: id,
      createdById: uid,
      startsAt: wallTimeToUtc(body.startsAt, institution.timezone),
      endsAt: wallTimeToUtc(body.endsAt, institution.timezone),
      reason: body.reason,
    });
  }

  @Manage()
  @Delete(':id/blocks/:blockId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Quitar un bloqueo' })
  removeBlock(@Param() { id, blockId }: VenueBlockParamsDto) {
    return this.venues.removeBlock(id, blockId);
  }

  @Manage()
  @Post(':id/photos')
  @ApiOperation({ summary: 'Agregar una foto o plano' })
  addPhoto(@Param() { id }: VenueIdParamDto, @Body() body: AddVenuePhotoDto) {
    return this.venues.addPhoto({ venueId: id, ...body });
  }

  @Manage()
  @Delete(':id/photos/:photoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Quitar una foto' })
  removePhoto(@Param() { id, photoId }: VenuePhotoParamsDto) {
    return this.venues.removePhoto(id, photoId);
  }

  @Public()
  @Get(':slug/availability')
  @ApiOperation({ summary: 'Franjas ocupadas del espacio (público)' })
  availability(@Param() { slug }: VenueSlugParamDto, @Query() query: VenueAvailabilityDto) {
    return this.venues.availability(slug, query);
  }

  @Public()
  @Get(':slug/events')
  @ApiOperation({ summary: 'Cartelera del espacio (público)' })
  events(@Param() { slug }: VenueSlugParamDto, @Query() query: VenueEventsDto) {
    return this.venues.eventsAt(slug, query);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Ficha pública del espacio' })
  getBySlug(@Param() { slug }: VenueSlugParamDto) {
    return this.venues.getBySlug(slug);
  }
}
