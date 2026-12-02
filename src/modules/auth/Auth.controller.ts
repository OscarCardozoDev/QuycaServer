import {
  Controller,
  Post,
  Body,
  Res,
  UnauthorizedException,
  ForbiddenException,
  UseGuards,
  Req,
  Get,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { PlatformPermissionGuard } from 'src/permissions/platform-permission.guard';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './Auth.service';
import { RefreshTokenService } from './refresh-token.service';
import { hashText, verifyText } from 'src/utils/crypto.util';
import {
  LoginDto,
  RegisterDto,
  VerifyCodeDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  AuthSessionResponseDto,
  PermissionsResponseDto,
} from './Auth.dto';
import { AuthGuard } from 'src/guards/jwt.guard';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import {
  AnyMember,
  AnySession,
  Public,
  RequirePlatformPermission,
} from 'src/permissions/permissions';
import { effectivePermissionsOf } from 'src/permissions/effective';
import { TenantGuard } from 'src/tenant/tenant.guard';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private configService: ConfigService,
    private readonly authService: AuthService,
    private jwtService: JwtService,
    private readonly refreshTokenService: RefreshTokenService,
  ) {}

  // ── private helpers ───────────────────────────────────────────────────────
  private accessCookieOptions(isProduction: boolean) {
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
      path: '/',
      maxAge: 1000 * 60 * 15, // 15 min, igual que el access token
    };
  }

  // El path distinto por entorno es lo que rompe en producción sin avisar:
  // `nginx.conf` hace `proxy_pass http://backend:3000/` sobre `location
  // /api/`, así que recorta el prefijo `/api` antes de que llegue al backend.
  // El navegador, en cambio, evalúa el path de la cookie contra la URL que
  // ÉL pidió (`/api/auth/refresh`), no contra la que ve Nest (`/auth/refresh`).
  // Si dejáramos `/auth` fijo, en producción la cookie de refresh jamás
  // matchearía y todos quedarían deslogueados cada 15 minutos.
  private refreshCookieOptions(isProduction: boolean) {
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
      path: isProduction ? '/api/auth' : '/auth',
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 días
    };
  }

  // Indicador legible por JS: las otras dos son httpOnly y el cliente no
  // puede saber si existen. Sin él, cada visitante anónimo pagaba un
  // `/user/me` 401 y un `/auth/refresh` 401 al abrir la app. No lleva nada
  // secreto: falsificarlo solo cuesta ese mismo par de 401.
  private sessionHintOptions(isProduction: boolean) {
    return {
      httpOnly: false,
      secure: isProduction,
      sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
      path: '/',
      maxAge: this.refreshCookieOptions(isProduction).maxAge,
    };
  }

  private setSessionCookies(
    res: Response,
    isProduction: boolean,
    tokens: { accessToken: string; refreshToken: string },
  ) {
    res.cookie(
      'access_token',
      tokens.accessToken,
      this.accessCookieOptions(isProduction),
    );
    res.cookie(
      'refresh_token',
      tokens.refreshToken,
      this.refreshCookieOptions(isProduction),
    );
    res.cookie('has_session', '1', this.sessionHintOptions(isProduction));
  }

  private clearSessionCookies(res: Response, isProduction: boolean) {
    res.clearCookie('access_token', this.accessCookieOptions(isProduction));
    res.clearCookie('refresh_token', this.refreshCookieOptions(isProduction));
    res.clearCookie('has_session', this.sessionHintOptions(isProduction));
  }

  // 5 cada 5 min, contados por email (AccountThrottlerGuard): frena la
  // fuerza bruta sobre una cuenta sin bloquear al resto del laboratorio.
  @Throttle({ default: { limit: 5, ttl: 300_000 } })
  @Public()
  @Post('login')
  @ApiOperation({ summary: 'Iniciar sesión' })
  @ApiResponse({ status: 201, type: AuthSessionResponseDto })
  async login(
    @Body() auth: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponseDto> {
    const credential = await this.authService.getCredentialByEmail(auth.mail);
    const isProduction =
      this.configService.get<string>('config.nodeEnv') === 'production';

    if (!credential) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const isValid = await verifyText(auth.password, credential.password);
    if (!isValid) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // Después de la contraseña, para no revelar qué cuentas existen (AB#267).
    if (credential.isActive === false) {
      throw new ForbiddenException('La cuenta está desactivada');
    }

    const tokens = await this.refreshTokenService.issuePair(
      credential.uid,
      credential.userTypeId ?? null,
    );

    this.setSessionCookies(res, isProduction, tokens);

    return {
      message: 'Login successful',
      nextSteps: credential.nextSteps,
    };
  }

  // 20 cada hora: alcanza para uso legítimo (una familia, un lab probando
  // altas) y frena el spam de cuentas.
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Registrar usuario' })
  @ApiResponse({ status: 201, type: AuthSessionResponseDto })
  async register(
    @Body() auth: RegisterDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionResponseDto> {
    const mail = auth.mail;
    auth.password = await hashText(auth.password);

    const { uid } = await this.authService.setCredentialData(auth);
    const isProduction =
      this.configService.get<string>('config.nodeEnv') === 'production';

    // Todavía no hay perfil en este punto del registro, así que no hay
    // userTypeId que firmar: null (soportado por issuePair/RefreshPayload).
    const tokens = await this.refreshTokenService.issuePair(uid, null);

    this.setSessionCookies(res, isProduction, tokens);

    // Los pasos los resuelve el backend igual que en el login. Antes el
    // registro solo devolvía `isEmailVerified: false` y el frontend inventaba
    // la lista, con lo cual un profesor invitado que se registraba se saltaba
    // `accept-invitation`.
    return {
      message: 'User registered successfully',
      nextSteps: await this.authService.getOnboardingSteps(uid, mail),
    };
  }

  // Sin @Throttle a propósito: el access token dura 15 min, así que una
  // clase que arrancó junta refresca junta. Limitar esta ruta deslogearía a
  // media aula de golpe cuando venza el token en bloque. El resguardo contra
  // abuso de esta ruta queda del lado de nginx (zona `api`, no `auth` —
  // Fase 2 del plan).
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotar el par access/refresh token' })
  @ApiResponse({ status: 200, description: 'Tokens rotados, cookies nuevas' })
  @ApiResponse({
    status: 401,
    description: 'Refresh token ausente, inválido, reusado o revocado',
  })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const isProduction =
      this.configService.get<string>('config.nodeEnv') === 'production';
    const rawToken = (req.cookies as Record<string, string> | undefined)?.[
      'refresh_token'
    ];

    if (!rawToken) {
      throw new UnauthorizedException('Refresh token ausente');
    }

    try {
      const tokens = await this.refreshTokenService.rotate(rawToken);
      this.setSessionCookies(res, isProduction, tokens);
      return { message: 'Token refrescado' };
    } catch (error) {
      this.clearSessionCookies(res, isProduction);
      throw error;
    }
  }

  // Tampoco se decora: mismo motivo que 'refresh' arriba, un cierre de
  // sesión en tanda (fin de una clase) no puede toparse con un límite.
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar sesión' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const isProduction =
      this.configService.get<string>('config.nodeEnv') === 'production';
    const rawToken = (req.cookies as Record<string, string> | undefined)?.[
      'refresh_token'
    ];

    // Mata la familia entera en el servidor, no solo la cookie del
    // navegador: ese era el bug original que motivó toda la fase.
    // revokeByToken() nunca lanza, así que logout siempre limpia y
    // devuelve 200, con cookie o sin ella, válida o no.
    if (rawToken) {
      await this.refreshTokenService.revokeByToken(rawToken);
    }

    this.clearSessionCookies(res, isProduction);
    return { message: 'Logged out' };
  }

  @AnySession()
  @Post('send-code')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Enviar código de verificación por correo' })
  async sendCode(@Req() req: AuthenticatedRequest) {
    await this.authService.sendVerificationCode(req.user.uid);
    return { message: 'Código enviado' };
  }

  @AnySession()
  @Post('verify-code')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Verificar código de correo' })
  async verifyCode(
    @Req() req: AuthenticatedRequest,
    @Body() dto: VerifyCodeDto,
  ) {
    await this.authService.verifyEmailCode(req.user.uid, dto.code);
    return { message: 'Código verificado' };
  }

  // Los permisos del rol en la institución activa (header X-Institution-Slug).
  // El backend sigue validando cada petición: esto solo le dice al frontend
  // qué mostrar (AB#61).
  @AnyMember()
  @Get('permissions')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Permisos del usuario en la institución activa' })
  @ApiResponse({ status: 200, type: PermissionsResponseDto })
  getPermissions(@Req() req: AuthenticatedRequest): PermissionsResponseDto {
    return {
      permissions: effectivePermissionsOf(
        req.contextRole,
        req.institution?.type,
      ),
    };
  }

  @Get('without-profile')
  @ApiOperation({
    summary: 'Obtener credenciales sin perfil de usuario (admin)',
  })
  @UseGuards(AuthGuard, PlatformPermissionGuard)
  @RequirePlatformPermission('platform.accounts')
  @HttpCode(HttpStatus.OK)
  async getWithoutProfile() {
    return this.authService.getCredentialsWithoutProfile();
  }

  // 3 cada 15 min: esta ruta manda correo (cuota de Resend), no solo cuenta
  // intentos.
  @Throttle({ default: { limit: 3, ttl: 900_000 } })
  @Public()
  @Post('forgot-password')
  @ApiOperation({ summary: 'Solicitar código de recuperación de contraseña' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.authService.sendPasswordResetCode(dto.mail);
    return { message: 'Código enviado' };
  }

  // 3 cada 15 min: mismo motivo que forgot-password, y además el código de
  // 6 dígitos es un blanco de fuerza bruta si no se limita.
  @Throttle({ default: { limit: 3, ttl: 900_000 } })
  @Public()
  @Post('reset-password')
  @ApiOperation({ summary: 'Resetear contraseña con código de verificación' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.authService.resetPassword(dto.mail, dto.code, dto.newPassword);
    return { message: 'Contraseña actualizada' };
  }
}
