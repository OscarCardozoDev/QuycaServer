import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import type { ActiveInstitution } from 'src/interface/jwtPayload';
import { RequirePermission } from 'src/permissions/permissions';
import { AuditReadService } from './audit-read.service';
import { AuditEventsPageDto, AuditEventsQueryDto } from './Audit.dto';

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly read: AuditReadService) {}

  // La institución sale de TenantGuard: un `institutionId` en la query no existe en el DTO.
  @Get('events')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('audit.view')
  @ApiOperation({ summary: 'Cambios de la institución activa' })
  @ApiResponse({ status: 200, type: AuditEventsPageDto })
  listEvents(
    @Institution() institution: ActiveInstitution,
    @Query() query: AuditEventsQueryDto,
  ): Promise<AuditEventsPageDto> {
    return this.read.listForInstitution(institution.uid, query);
  }
}
