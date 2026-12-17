import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export const AUDIT_CATEGORIES = ['create', 'update', 'delete'] as const;
export const AUTH_EVENT_KINDS = [
  'login',
  'logout',
  'login_failed',
  'password_code_requested',
  'password_changed',
  'password_code_failed',
] as const;

// ── Consultas ────────────────────────────────────────────────────────────

/** Filtros del director. La institución sale del guard, nunca de la query. */
export class AuditEventsQueryDto {
  @ApiPropertyOptional({ description: 'Desde (ISO 8601, inclusive)' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'Hasta (ISO 8601, exclusivo)' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ enum: AUDIT_CATEGORIES })
  @IsOptional()
  @IsIn(AUDIT_CATEGORIES)
  category?: (typeof AUDIT_CATEGORIES)[number];

  @ApiPropertyOptional({ description: '"Mostrar más acciones" de una persona' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Nombre de la persona; en la plataforma, también IP',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'nextCursor de la página anterior' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

/** Filtros del equipo de Quyca: los del director más institución e IP. */
export class PlatformAuditEventsQueryDto extends AuditEventsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional({ description: '"Ver esta IP"' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ip?: string;
}

export class AuthEventsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  institutionId?: string;

  @ApiPropertyOptional({ enum: AUTH_EVENT_KINDS })
  @IsOptional()
  @IsIn(AUTH_EVENT_KINDS)
  kind?: (typeof AUTH_EVENT_KINDS)[number];

  @ApiPropertyOptional({ description: 'Nombre, correo o IP' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class AuthSummaryQueryDto {
  @ApiPropertyOptional({
    description: 'Día YYYY-MM-DD en hora de Colombia; hoy por defecto',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  day?: string;
}

// ── Respuestas ───────────────────────────────────────────────────────────

class AuditInstitutionDto {
  @ApiProperty({ type: String, nullable: true })
  id!: string | null;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;
}

class AuditActorDto {
  @ApiProperty({ type: String, nullable: true })
  userId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  role!: string | null;

  @ApiProperty({ enum: ['institution', 'platform'], nullable: true })
  roleScope!: 'institution' | 'platform' | null;
}

class AuditActionDto {
  @ApiProperty({ enum: AUDIT_CATEGORIES })
  category!: (typeof AUDIT_CATEGORIES)[number];

  @ApiProperty()
  summary!: string;

  @ApiProperty({ enum: ['POST', 'PUT', 'PATCH', 'DELETE'] })
  method!: 'POST' | 'PUT' | 'PATCH' | 'DELETE';

  @ApiProperty()
  route!: string;
}

class AuditTargetDto {
  @ApiProperty({ type: String, nullable: true })
  type!: string | null;

  @ApiProperty({ type: String, nullable: true })
  id!: string | null;

  @ApiProperty({ type: String, nullable: true })
  label!: string | null;
}

class AuditClientDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Solo para el equipo de Quyca',
  })
  ip?: string | null;

  @ApiProperty({ type: String, nullable: true })
  userAgent!: string | null;
}

export class AuditEventDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  occurredAt!: string;

  @ApiProperty({ type: AuditInstitutionDto })
  institution!: AuditInstitutionDto;

  @ApiProperty({ type: AuditActorDto })
  actor!: AuditActorDto;

  @ApiProperty({ type: AuditActionDto })
  action!: AuditActionDto;

  @ApiProperty({ type: AuditTargetDto })
  target!: AuditTargetDto;

  @ApiProperty()
  statusCode!: number;

  @ApiProperty({ type: AuditClientDto })
  client!: AuditClientDto;
}

export class AuditEventsPageDto {
  @ApiProperty({ type: [AuditEventDto] })
  items!: AuditEventDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty({ description: 'Total del filtro, sin el cursor' })
  total!: number;
}

class AuthAccountDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  role!: string | null;
}

class AuthReasonsDto {
  @ApiPropertyOptional()
  wrong_password?: number;

  @ApiPropertyOptional()
  account_disabled?: number;

  @ApiPropertyOptional()
  rate_limited?: number;

  @ApiPropertyOptional()
  wrong_code?: number;

  @ApiPropertyOptional()
  expired_code?: number;
}

export class AuthEventDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: AUTH_EVENT_KINDS })
  kind!: (typeof AUTH_EVENT_KINDS)[number];

  @ApiProperty({ type: AuthAccountDto })
  account!: AuthAccountDto;

  @ApiProperty({ type: [String] })
  institutionIds!: string[];

  @ApiProperty({ type: [AuditInstitutionDto] })
  institutions!: AuditInstitutionDto[];

  @ApiProperty({ type: AuditClientDto })
  client!: AuditClientDto;

  @ApiProperty()
  firstAt!: string;

  @ApiProperty()
  lastAt!: string;

  @ApiProperty()
  attempts!: number;

  @ApiProperty({ type: AuthReasonsDto })
  reasons!: AuthReasonsDto;
}

export class AuthEventsPageDto {
  @ApiProperty({ type: [AuthEventDto] })
  items!: AuthEventDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty({ description: 'Total del filtro, sin el cursor' })
  total!: number;
}

export class AuthSummaryDto {
  @ApiProperty()
  day!: string;

  @ApiProperty({ description: 'Grupos de intentos fallidos del día' })
  failedGroups!: number;

  @ApiProperty({ description: 'Intentos sumados de esos grupos' })
  failedAttempts!: number;

  @ApiProperty({ description: 'Intentos bloqueados por el límite (429)' })
  rateLimited!: number;

  @ApiProperty({ description: 'Contraseñas cambiadas' })
  passwordChanges!: number;

  @ApiProperty({ description: 'Códigos de recuperación pedidos' })
  codesRequested!: number;
}

export class AuditInstitutionOptionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;
}
