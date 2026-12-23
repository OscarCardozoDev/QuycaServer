import { ApiProperty } from '@nestjs/swagger';
import {
  Equals,
  IsEmail,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { MAX_EMAIL, MAX_PASSWORD, NormalizeEmail } from 'src/common/validation';
import { ONBOARDING_STEPS, OnboardingStep } from './onboarding-steps';
import { PERMISSIONS, Permission } from 'src/permissions/permissions';

/**
 * Lo que el usuario puede hacer en la institución activa, ya calculado. El
 * frontend decide con esto qué mostrar; nunca recibe el mapa ni compara roles.
 * Ver documentacion/Decisiones/Permisos.md.
 */
export class PermissionsResponseDto {
  @ApiProperty({
    enum: Object.keys(PERMISSIONS),
    isArray: true,
    example: ['groups.manage', 'members.invite'],
  })
  permissions: Permission[];
}

/**
 * Respuesta de /auth/login y /auth/register. Las dos devuelven lo mismo porque
 * las dos abren sesión: el frontend monta el wizard con `nextSteps` sin
 * importar por cuál de los dos entró.
 *
 * `isEmailVerified` ya no viaja: quedaba implícito en que `verify-email`
 * aparezca o no en `nextSteps`, y tener las dos cosas invitaba a que se
 * contradijeran.
 */
export class AuthSessionResponseDto {
  @ApiProperty({ example: 'Login successful' })
  message: string;

  @ApiProperty({
    description:
      'Pasos pendientes del alta, en orden. Vacío = va directo al dashboard.',
    enum: ONBOARDING_STEPS,
    isArray: true,
    example: ['verify-email', 'create-profile', 'choose-platform-group'],
  })
  nextSteps: OnboardingStep[];
}

export class OnboardingResponseDto {
  @ApiProperty({
    description: 'Pasos pendientes del registro, en orden. Vacío = ninguno.',
    enum: ONBOARDING_STEPS,
    isArray: true,
    example: ['verify-email', 'create-profile'],
  })
  nextSteps: OnboardingStep[];
}

export class LoginDto {
  @ApiProperty({ example: 'artista@gmail.com' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(MAX_EMAIL)
  mail: string;

  @ApiProperty({ example: 'password123' })
  @IsString()
  @MinLength(6)
  // bcryptjs trunca en 72 bytes EN SILENCIO: sin este tope, una contrasena de
  // 80 caracteres funciona con los primeros 72 y el usuario nunca se entera.
  @MaxLength(MAX_PASSWORD)
  password: string;
}

export class RegisterDto {
  // Sin restriccion de dominio: Quyca es multi-institucion. Limitar el alta a
  // @usantoto.edu.co dejaba fuera a toda institucion que no sea la USTA y a
  // los artistas independientes, que son la mitad del modelo de registro.
  @ApiProperty({ example: 'artista@gmail.com' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(MAX_EMAIL)
  mail: string;

  @ApiProperty({ example: 'password123' })
  @IsString()
  @MinLength(8)
  // bcryptjs trunca en 72 bytes EN SILENCIO: sin este tope, una contrasena de
  // 80 caracteres funciona con los primeros 72 y el usuario nunca se entera.
  @MaxLength(MAX_PASSWORD)
  password: string;

  @ApiProperty({ example: true, description: 'Acepta los términos y condiciones' })
  @Equals(true, { message: 'Debes aceptar los términos y condiciones' })
  acceptsTerms: boolean;

  @ApiProperty({ example: true, description: 'Autoriza el tratamiento de sus datos' })
  @Equals(true, { message: 'Debes autorizar el tratamiento de tus datos' })
  acceptsPrivacy: boolean;
}

export class VerifyCodeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'El código debe ser numérico de 6 dígitos' })
  code: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'artista@gmail.com' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(MAX_EMAIL)
  mail: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'artista@gmail.com' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(MAX_EMAIL)
  mail: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'El código debe ser numérico de 6 dígitos' })
  code: string;

  @ApiProperty({ example: 'NuevaContraseña@123' })
  @IsString()
  @MinLength(8)
  @MaxLength(MAX_PASSWORD)
  newPassword: string;
}
