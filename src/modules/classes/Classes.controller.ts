import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  UseGuards,
  Body,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ClassesService } from './Classes.service';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import type {
  ActiveInstitution,
  AuthenticatedRequest,
} from 'src/interface/jwtPayload';
import { CurrentUser } from 'src/decorators/currentUser';
import {
  ClassParamsDto,
  AttendanceParamsDto,
  GroupParamDto,
  CalendarRangeDto,
  CreateClassDto,
  UpdateTopicDto,
  AttendDto,
  CancelClassDto,
  RescheduleClassDto,
  CancelRangeDto,
} from './Classes.dto';

/** Contexto del guard (nunca del DTO): quién, con qué rol y en qué zona. */
const actorOf = (
  uid: string,
  req: AuthenticatedRequest,
  institution: ActiveInstitution,
) => ({
  uid,
  contextRole: req.contextRole || '',
  timezone: institution.timezone,
});

@ApiTags('classes')
@UseGuards(AuthGuard, TenantGuard)
@Controller('classes')
export class ClassesController {
  constructor(private readonly classesService: ClassesService) {}

  // Fixed-prefix routes first
  @Post('create')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Crear clase manual' })
  async create(
    @Body() body: CreateClassDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.create({
      groupId: body.groupId,
      date: new Date(body.date),
      startTime: body.startTime,
      endTime: body.endTime,
      topic: body.topic,
      institutionId: institution.uid,
      ...actorOf(uid, req, institution),
    });
  }

  @Post('attend')
  @UseGuards(ContextRoleGuard)
  // `self-taught` e `independent` se agregaron el 2026-08-25: los dos se suman
  // a un grupo por su cuenta desde /explore-groups, así que también asisten a
  // sus clases. `institutional` queda afuera a propósito: el docente toma la
  // asistencia, no la marca.
  // La membresía la sigue verificando el servicio (usersGroups), así que el rol
  // no es lo único que separa a una persona de la clase de otro grupo.
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.5.
  @RequireContextRole('student', 'self-taught', 'independent')
  @ApiOperation({ summary: 'Registrar asistencia del estudiante autenticado' })
  async attend(
    @CurrentUser('uid') userId: string,
    @Body() body: AttendDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.attend({
      classId: body.classId,
      userId,
      institutionId: institution.uid,
      timezone: institution.timezone,
    });
  }

  // Cualquier miembro: lo que ve se acota por rol en el service.
  @Get('calendar')
  @ApiOperation({
    summary: 'Grupos visibles del usuario y sus clases en un rango de fechas',
  })
  async getCalendar(
    @Query() query: CalendarRangeDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classesService.getCalendar({
      from: query.from,
      to: query.to,
      uid,
      contextRole: req.contextRole || '',
    });
  }

  @Get('attendance-summary')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional', 'independent')
  @ApiOperation({ summary: 'Resumen de asistencia por grupo (semestre)' })
  async getAttendanceSummary(
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classesService.getAttendanceSummary({
      uid,
      contextRole: req.contextRole || '',
    });
  }

  @Post('cancel-range')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({
    summary:
      'Cancelar las clases de un grupo en un rango; salta las que tienen asistencia',
  })
  async cancelRange(
    @Body() body: CancelRangeDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.cancelRange({
      ...body,
      ...actorOf(uid, req, institution),
    });
  }

  @Get('group/:groupId')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Clases del grupo con su resumen de asistencia' })
  async getByGroup(
    @Param() params: GroupParamDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.getByGroup({
      groupId: params.groupId,
      ...actorOf(uid, req, institution),
    });
  }

  // Cualquier miembro del grupo (Home del estudiante): no gestiona nada.
  @Get('current/:groupId')
  @ApiOperation({ summary: '¿Hay clase activa ahora para el grupo?' })
  async getCurrent(
    @Param() params: GroupParamDto,
    @CurrentUser('uid') uid: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.getCurrentClass({
      groupId: params.groupId,
      uid,
      timezone: institution.timezone,
    });
  }

  // Parameterized routes after: `:uid` va DESPUÉS de todas las rutas fijas.
  @Get(':uid')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Detalle de la clase con su lista de asistencia' })
  async getDetail(
    @Param() params: ClassParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.getDetail({
      classId: params.uid,
      ...actorOf(uid, req, institution),
    });
  }

  @Patch(':uid/topic')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Actualizar temática y/o reseña de la clase' })
  async updateTopic(
    @Param() params: ClassParamsDto,
    @Body() body: UpdateTopicDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.updateTopic({
      classId: params.uid,
      topic: body.topic,
      review: body.review,
      ...actorOf(uid, req, institution),
    });
  }

  @Patch(':uid/cancel')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Cancelar una clase (no pasada) con motivo' })
  async cancel(
    @Param() params: ClassParamsDto,
    @Body() body: CancelClassDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.cancel({
      classId: params.uid,
      reason: body.reason,
      ...actorOf(uid, req, institution),
    });
  }

  @Patch(':uid/restore')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Restaurar una clase cancelada' })
  async restore(
    @Param() params: ClassParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.restore({
      classId: params.uid,
      ...actorOf(uid, req, institution),
    });
  }

  @Patch(':uid/reschedule')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Mover la clase a otra fecha/hora' })
  async reschedule(
    @Param() params: ClassParamsDto,
    @Body() body: RescheduleClassDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.reschedule({
      classId: params.uid,
      date: body.date,
      startTime: body.startTime,
      endTime: body.endTime,
      ...actorOf(uid, req, institution),
    });
  }

  @Delete(':uid/attendance/:attendanceUid')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({
    summary:
      'Quitar un registro de asistencia (hasta 3 días después de la clase)',
  })
  async removeAttendance(
    @Param() params: AttendanceParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.removeAttendance({
      classId: params.uid,
      attendanceId: params.attendanceUid,
      ...actorOf(uid, req, institution),
    });
  }
}
