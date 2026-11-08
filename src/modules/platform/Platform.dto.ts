import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, Matches } from 'class-validator';
import {
  PLATFORM_PERMISSIONS,
  PLATFORM_ROLES,
  type PlatformPermission,
  type PlatformRole,
} from 'src/permissions/permissions';
import { NormalizeEmail } from 'src/common/validation';

export class PlatformPermissionsResponseDto {
  @ApiProperty({
    enum: Object.keys(PLATFORM_PERMISSIONS),
    isArray: true,
    example: ['platform.lessons.review'],
  })
  permissions: PlatformPermission[];
}

const REVIEW = ['PENDING', 'APPROVED', 'SUSPENDED'] as const;

export class ListInstitutionsQueryDto {
  @ApiProperty({
    enum: REVIEW,
    required: false,
    description: 'Sin filtro trae todas',
  })
  @IsOptional()
  @IsIn(REVIEW)
  reviewStatus?: (typeof REVIEW)[number];
}

export class ReviewInstitutionDto {
  @ApiProperty({ enum: ['APPROVED', 'SUSPENDED'] })
  @IsIn(['APPROVED', 'SUSPENDED'])
  reviewStatus: 'APPROVED' | 'SUSPENDED';
}

export class AssignPlanDto {
  @ApiProperty({ example: 'academia' })
  @IsString()
  @Matches(/^[a-z0-9-]+$/)
  planSlug: string;
}

export class GrantPlatformRoleDto {
  @ApiProperty({ example: 'curadora@quyca.art' })
  @NormalizeEmail()
  @IsEmail()
  mail: string;

  @ApiProperty({ enum: PLATFORM_ROLES })
  @IsIn(PLATFORM_ROLES)
  role: PlatformRole;
}
