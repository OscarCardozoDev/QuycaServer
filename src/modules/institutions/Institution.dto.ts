import {
  Equals,
  IsString,
  IsEmail,
  IsIn,
  MinLength,
  MaxLength,
  Matches,
  IsOptional,
  IsBoolean,
  IsTimeZone,
  IsNotEmpty,
  IsUUID,
  IsDateString,
  ValidateIf,
} from 'class-validator';
import { VenueKind } from 'src/generated/prisma/client';
import {
  NOMBRE_PERSONA,
  NOMBRE_PERSONA_MSG,
  SLUG,
  SLUG_MSG,
  MAX_EMAIL,
  MAX_PASSWORD,
  NormalizeEmail,
  Trim,
} from 'src/common/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
  ALL_INVITABLE_ROLES,
  SUBDIRECTOR_ROLE,
  type InvitableRole,
} from 'src/permissions/permissions';

export class SlugAvailableDto {
  @ApiProperty({ example: 'esp-usta' })
  @IsString()
  @Matches(SLUG, { message: SLUG_MSG })
  slug: string;
}

export class CreateInstitutionDto {
  @ApiProperty() @IsString() @MaxLength(100) name: string;

  /**
   * El campo mas delicado del proyecto: viaja en el header
   * `X-Institution-Slug` y es lo que el TenantGuard usa para resolver el
   * tenant. Hasta hoy aceptaba cualquier string.
   */
  @ApiProperty({ example: 'usta-tunja' })
  @IsString()
  @Matches(SLUG, { message: SLUG_MSG })
  slug: string;

  @ApiProperty({ enum: ['EDUCATIONAL', 'INDEPENDENT', 'VENUE'] })
  @IsIn(['EDUCATIONAL', 'INDEPENDENT', 'VENUE'])
  type: 'EDUCATIONAL' | 'INDEPENDENT' | 'VENUE';

  /** Obligatorio con `type = VENUE`; en los demás tipos el service lo rechaza con 400. */
  @ApiProperty({ enum: VenueKind, required: false })
  @ValidateIf((o) => o.type === 'VENUE')
  @IsIn(Object.values(VenueKind))
  venueKind?: VenueKind;

  @ApiProperty({ example: 'Tunja' })
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'La ciudad es obligatoria' })
  @MaxLength(80)
  city: string;

  @ApiProperty({ example: 'Maria' })
  @IsString()
  @Matches(NOMBRE_PERSONA, { message: NOMBRE_PERSONA_MSG })
  representativeName: string;

  @ApiProperty({ example: 'Peña' })
  @IsString()
  @Matches(NOMBRE_PERSONA, { message: NOMBRE_PERSONA_MSG })
  representativeLastName: string;

  @ApiProperty({ example: 'America/Lima', description: 'Zona horaria IANA' })
  @IsTimeZone()
  @MaxLength(64)
  timezone: string;

  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(MAX_EMAIL) email: string;
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(MAX_PASSWORD)
  password: string;

  @ApiProperty({ example: true, description: 'Acepta los términos y condiciones' })
  @Equals(true, { message: 'Debes aceptar los términos y condiciones' })
  acceptsTerms: boolean;

  @ApiProperty({ example: true, description: 'Autoriza el tratamiento de sus datos' })
  @Equals(true, { message: 'Debes autorizar el tratamiento de tus datos' })
  acceptsPrivacy: boolean;
}

export class UpdateInstitutionDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'El nombre no puede quedar vacío' })
  @MaxLength(100)
  name?: string;

  @ApiProperty({ required: false, example: 'Tunja' })
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty({ message: 'La ciudad no puede quedar vacía' })
  @MaxLength(80)
  city?: string;

  /** Último día de clases que generan los horarios. */
  @ApiProperty({ required: false, example: '2026-12-11' })
  @IsOptional()
  @IsDateString({ strict: true }, { message: 'Fecha en formato AAAA-MM-DD' })
  semesterEndDate?: string;
}

/**
 * La duración de la invitación NO es un campo del DTO a propósito.
 *
 * Antes venía como `expiresInDays` (1 a 30 días) y el cliente la elegía. Un
 * token que abre la puerta de una institución no puede tener una vida que
 * decida quien envía el request: el tope son 3 días y lo fija el service con
 * INVITATION_EXPIRY_DAYS. Si volvés a agregar el campo acá, el tope deja de
 * existir — el ValidationPipe corre con forbidNonWhitelisted, así que hoy
 * mandarlo devuelve 400 en lugar de ignorarse en silencio.
 */
export class CreateInvitationDto {
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(MAX_EMAIL) toEmail: string;
  /** Que el tipo de institución lo admita lo decide el service (`INVITABLE_ROLES`). */
  @ApiProperty({ enum: ALL_INVITABLE_ROLES })
  @IsIn(ALL_INVITABLE_ROLES)
  targetRole: InvitableRole;
}

export class RespondInvitationDto {
  @ApiProperty() @IsBoolean() accept: boolean;
}

export class ChangePlanDto {
  /**
   * `null` = "seguir con el gratuito": no cambia de plan, solo registra que
   * el director ya decidió, para que el onboarding no vuelva a preguntar.
   */
  @ApiProperty({ required: false, nullable: true, example: 'academia' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  planSlug?: string | null;
}

const MEMBER_ROLES = [SUBDIRECTOR_ROLE, ...ALL_INVITABLE_ROLES] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export class ChangeMemberRoleDto {
  /** Que el tipo de institución lo admita lo decide el service, como en las invitaciones. */
  @ApiProperty({ enum: MEMBER_ROLES })
  @IsIn(MEMBER_ROLES)
  role: MemberRole;
}

export class TransferDirectorDto {
  /** Un subdirector activo de la institución. */
  @ApiProperty() @IsUUID() userId: string;
}
