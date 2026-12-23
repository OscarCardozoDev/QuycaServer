import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { PlatformPermissionGuard } from 'src/permissions/platform-permission.guard';
import { RequirePlatformPermission } from 'src/permissions/permissions';
import { AuditReadService } from './audit-read.service';
import {
  AuditEventsPageDto,
  AuditInstitutionOptionDto,
  AuthEventsPageDto,
  AuthEventsQueryDto,
  AuthSummaryDto,
  AuthSummaryQueryDto,
  PlatformAuditEventsQueryDto,
} from './Audit.dto';

@ApiTags('audit')
@Controller('platform/audit')
@UseGuards(AuthGuard, PlatformPermissionGuard)
export class AuditPlatformController {
  constructor(private readonly read: AuditReadService) {}

  @Get('events')
  @RequirePlatformPermission('platform.audit')
  @ApiOperation({ summary: 'Cambios de todas las instituciones, con IP' })
  @ApiResponse({ status: 200, type: AuditEventsPageDto })
  listEvents(
    @Query() query: PlatformAuditEventsQueryDto,
  ): Promise<AuditEventsPageDto> {
    return this.read.listAll(query);
  }

  @Get('auth-events')
  @RequirePlatformPermission('platform.audit')
  @ApiOperation({ summary: 'Sesión y contraseña' })
  @ApiResponse({ status: 200, type: AuthEventsPageDto })
  listAuthEvents(
    @Query() query: AuthEventsQueryDto,
  ): Promise<AuthEventsPageDto> {
    return this.read.listAuth(query);
  }

  @Get('auth-summary')
  @RequirePlatformPermission('platform.audit')
  @ApiOperation({ summary: 'Resumen del día de sesión y contraseña' })
  @ApiResponse({ status: 200, type: AuthSummaryDto })
  summary(@Query() query: AuthSummaryQueryDto): Promise<AuthSummaryDto> {
    return this.read.summary(query.day);
  }

  @Get('institutions')
  @RequirePlatformPermission('platform.audit')
  @ApiOperation({ summary: 'Instituciones para el filtro de la auditoría' })
  @ApiResponse({ status: 200, type: [AuditInstitutionOptionDto] })
  institutions(): Promise<AuditInstitutionOptionDto[]> {
    return this.read.institutions();
  }
}
