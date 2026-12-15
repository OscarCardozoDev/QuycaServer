import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { AnyMember } from 'src/permissions/permissions';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { PendingService } from './Pending.service';

/**
 * Del tenant: pide `X-Institution-Slug`. Cualquier miembro; cada contador
 * aparece solo si la sesión tiene su permiso.
 */
@ApiTags('pending')
@Controller('pending-counts')
export class PendingController {
  constructor(private readonly service: PendingService) {}

  @AnyMember()
  @Get()
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Contadores del sidebar de la institución activa' })
  counts(@Req() req: AuthenticatedRequest) {
    return this.service.counts({
      uid: req.user.uid,
      contextRole: req.contextRole ?? '',
      institutionType: req.institution?.type,
    });
  }
}
