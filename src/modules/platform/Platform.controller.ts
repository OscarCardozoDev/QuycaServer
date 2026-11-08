import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import { PlatformPermissionGuard } from 'src/permissions/platform-permission.guard';
import {
  AnySession,
  RequirePlatformPermission,
} from 'src/permissions/permissions';
import { PlatformService } from './Platform.service';
import { InstitutionService } from 'src/modules/institutions/Institution.service';
import {
  AssignPlanDto,
  GrantPlatformRoleDto,
  ListInstitutionsQueryDto,
  PlatformPermissionsResponseDto,
  ReviewInstitutionDto,
} from './Platform.dto';

/** Equipo de Quyca (AB#62): revisión de instituciones y asignación de roles. */
@ApiTags('platform')
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly platformService: PlatformService,
    private readonly institutionService: InstitutionService,
  ) {}

  // No depende de la institución activa: el equipo trabaja sobre la
  // plataforma entera. El frontend lo pide una vez por sesión.
  @AnySession()
  @Get('permissions')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Permisos del usuario en el equipo de Quyca' })
  @ApiResponse({ status: 200, type: PlatformPermissionsResponseDto })
  async permissions(
    @CurrentUser('uid') uid: string,
  ): Promise<PlatformPermissionsResponseDto> {
    return { permissions: await this.platformService.permissionsOf(uid) };
  }

  @Get('institutions')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.institutions.review', 'platform.plans')
  @ApiOperation({ summary: 'Instituciones para revisar o asignarles plan' })
  listInstitutions(@Query() query: ListInstitutionsQueryDto) {
    return this.platformService.listInstitutions(query.reviewStatus);
  }

  @Patch('institutions/:uid/review')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.institutions.review')
  @ApiOperation({
    summary: 'Activar o suspender una institución (Gestor cultural)',
  })
  reviewInstitution(
    @Param('uid', new ParseUUIDPipe()) uid: string,
    @Body() dto: ReviewInstitutionDto,
  ) {
    return this.platformService.reviewInstitution(uid, dto.reviewStatus);
  }

  @Patch('institutions/:uid/plan')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.plans')
  @ApiOperation({ summary: 'Asignar un plan, pago incluido (Superadministrador)' })
  assignPlan(
    @Param('uid', new ParseUUIDPipe()) uid: string,
    @Body() dto: AssignPlanDto,
  ) {
    return this.institutionService.assignPlan(uid, dto.planSlug);
  }

  @Get('team')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.team')
  @ApiOperation({ summary: 'Equipo de Quyca (Superadministrador)' })
  listTeam() {
    return this.platformService.listTeam();
  }

  @Post('team')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.team')
  @ApiOperation({
    summary:
      'Dar un rol del equipo a una cuenta existente (Superadministrador)',
  })
  grant(@Body() dto: GrantPlatformRoleDto) {
    return this.platformService.grant(dto.mail, dto.role);
  }

  @Delete('team/:userId')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.team')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Quitar el rol del equipo (Superadministrador)' })
  revoke(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.platformService.revoke(userId);
  }
}
