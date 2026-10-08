import {
  Controller,
  Get,
  Post,
  Patch,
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
  GroupParamDto,
  GetClassesDto,
  CalendarRangeDto,
  CreateClassDto,
  UpdateTopicDto,
  AttendDto,
} from './Classes.dto';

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
    @Institution() institution: ActiveInstitution,
  ) {
    return this.classesService.create({
      groupId: body.groupId,
      date: new Date(body.date),
      startTime: body.startTime,
      endTime: body.endTime,
      topic: body.topic,
      institutionId: institution.uid,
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

  @Get('group/:groupId')
  @ApiOperation({ summary: 'Obtener sesiones del grupo para el calendario' })
  async getByGroup(
    @Param() params: GroupParamDto,
    @Query() query: GetClassesDto,
  ) {
    return this.classesService.getByGroup(params.groupId, query.from, query.to);
  }

  @Get('current/:groupId')
  @ApiOperation({ summary: '¿Hay clase activa ahora para el grupo?' })
  async getCurrent(@Param() params: GroupParamDto) {
    return this.classesService.getCurrentClass(params.groupId);
  }

  // Parameterized routes after
  @Get(':uid/attendance')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Listar estudiantes que asistieron a la clase' })
  async getAttendance(@Param() params: ClassParamsDto) {
    return this.classesService.getAttendance(params.uid);
  }

  @Patch(':uid/topic')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Actualizar temática y/o reseña de la clase' })
  async updateTopic(
    @Param() params: ClassParamsDto,
    @Body() body: UpdateTopicDto,
  ) {
    return this.classesService.updateTopic({
      classId: params.uid,
      topic: body.topic,
      review: body.review,
    });
  }
}
