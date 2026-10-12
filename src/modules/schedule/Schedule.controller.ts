import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  UseGuards,
  Body,
  Param,
  Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ScheduleService } from './Schedule.service';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import { CurrentUser } from 'src/decorators/currentUser';
import type {
  ActiveInstitution,
  AuthenticatedRequest,
} from 'src/interface/jwtPayload';
import {
  CreateScheduleDto,
  UpdateScheduleDto,
  ScheduleParamsDto,
  GroupParamDto,
} from './Schedule.dto';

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

@ApiTags('schedule')
@UseGuards(AuthGuard, TenantGuard)
@Controller('schedule')
export class ScheduleController {
  constructor(private readonly scheduleService: ScheduleService) {}

  @Post('create')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Crear horario y generar sesiones del semestre' })
  async create(
    @Body() body: CreateScheduleDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.scheduleService.create({
      ...body,
      institutionId: institution.uid,
      ...actorOf(uid, req, institution),
    });
  }

  @Get('group/:groupId')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Obtener horarios activos del grupo' })
  async getByGroup(
    @Param() params: GroupParamDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.scheduleService.getByGroup({
      groupId: params.groupId,
      ...actorOf(uid, req, institution),
    });
  }

  @Put(':uid')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({ summary: 'Actualizar horario y regenerar sesiones futuras' })
  async update(
    @Param() params: ScheduleParamsDto,
    @Body() body: UpdateScheduleDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.scheduleService.update({
      scheduleId: params.uid,
      data: body,
      institutionId: institution.uid,
      ...actorOf(uid, req, institution),
    });
  }

  @Delete(':uid')
  @UseGuards(ContextRoleGuard)
  @RequireContextRole('rector', 'coordinator', 'institutional')
  @ApiOperation({
    summary:
      'Desactivar horario y eliminar sesiones futuras sin asistencia, cancelación ni reprogramación',
  })
  async remove(
    @Param() params: ScheduleParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.scheduleService.remove({
      scheduleId: params.uid,
      ...actorOf(uid, req, institution),
    });
  }
}
