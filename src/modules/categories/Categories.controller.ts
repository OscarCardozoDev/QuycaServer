import { Controller, Get, Post, Patch, Body, Param, UseGuards, Req } from '@nestjs/common';
import { PlatformPermissionGuard } from 'src/permissions/platform-permission.guard';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { CategoriesService } from './Categories.service';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import { AllowCrossTenant } from 'src/decorators/cross-tenant.decorator';
import { CrossTenantGuard } from 'src/tenant/cross-tenant.guard';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import {
  CreateCategoryDto, UpdateCategoryDto,
  CreateContentRequestDto, ReviewContentRequestDto,
} from './Categories.dto';
import { AnyMember, Public, RequirePermission, RequirePlatformPermission } from 'src/permissions/permissions';
import { FeatureGuard } from 'src/guards/feature.guard';
import { RequireFeature } from 'src/decorators/feature.decorator';

@ApiTags('categories')
@Controller()
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @Public()
  @Get('categories')
  @ApiOperation({ summary: 'Listar categorías activas (público)' })
  getActiveCategories() {
    return this.categoriesService.getActiveCategories();
  }

  @Post('categories')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.catalog')
  @ApiOperation({ summary: 'Crear categoría global (SUPER_ADMIN)' })
  createCategory(@Body() dto: CreateCategoryDto) {
    return this.categoriesService.createCategory(dto);
  }

  @Patch('categories/:id')
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.catalog')
  @ApiOperation({ summary: 'Actualizar categoría global (SUPER_ADMIN)' })
  updateCategory(@Param('id') id: string, @Body() dto: UpdateCategoryDto) {
    return this.categoriesService.updateCategory(id, dto);
  }

  @Post('content-requests')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard)
  @RequirePermission('content.request')
  @RequireFeature('content_requests')
  @ApiOperation({ summary: 'Solicitar nueva categoría o estilo' })
  createRequest(
    @Body() dto: CreateContentRequestDto,
    @Institution() institution: { uid: string },
  ) {
    return this.categoriesService.createContentRequest({
      institutionId: institution.uid,
      type: dto.type,
      requestedName: dto.requestedName,
      categoryId: dto.categoryId,
      justification: dto.justification,
    });
  }

  @Get('content-requests')
  @UseGuards(AuthGuard, CrossTenantGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.content.review')
  @AllowCrossTenant()
  @ApiOperation({ summary: 'Listar todas las solicitudes (SUPER_ADMIN)' })
  getAllRequests() {
    return this.categoriesService.getAllContentRequests();
  }

  @AnyMember()
  @Get('content-requests/mine')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Listar solicitudes de la institución activa' })
  getMyRequests() {
    return this.categoriesService.getInstitutionContentRequests();
  }

  @Patch('content-requests/:id/review')
  @UseGuards(AuthGuard, CrossTenantGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.content.review')
  @AllowCrossTenant()
  @ApiOperation({ summary: 'Aprobar o rechazar solicitud (SUPER_ADMIN)' })
  reviewRequest(
    @Param('id') id: string,
    @Body() dto: ReviewContentRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.categoriesService.reviewContentRequest({
      requestId: id,
      reviewedBy: req.user.uid,
      approved: dto.approved,
      reviewNote: dto.reviewNote,
    });
  }
}
