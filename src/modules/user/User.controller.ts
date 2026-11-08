// server/src/modules/user/User.controller.ts
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  UseGuards,
  Get,
  Post,
  Put,
  Patch,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from 'src/decorators/currentUser';
import { UserService } from './User.service';
import {
  CreateStudentDto,
  UpdateUserDto,
  UpdateUserPhotoDto,
} from './User.dto';
import type { JwtPayload } from 'src/interface/jwtPayload';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import {
  AnySession,
  Public,
  RequirePermission,
} from 'src/permissions/permissions';

@ApiTags('user')
@Controller('user')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @AnySession()
  @Post('create')
  @ApiOperation({ summary: 'Crear perfil de estudiante' })
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async createUser(
    @Body() body: CreateStudentDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.userService.createStudentUseCase({
      uid,
      user: {
        name: body.name,
        lastName: body.lastName,
        username: body.username,
        description: body.description,
        gender: body.gender,
        telNumber: body.telNumber,
        roleData: body.roleData,
      },
      photo: body.photo,
    });
  }

  // Solo el director: la lista trae teléfono, género y datos de rol de todos los
  // miembros (AB#265). Las tres pantallas que la usan son de administración.
  @Get('allActive')
  @ApiOperation({ summary: 'Obtener todos los usuarios activos' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.list')
  @HttpCode(HttpStatus.OK)
  async getActiveUsers(@Institution() institution: { uid: string }) {
    return this.userService.getActiveUsers(institution.uid);
  }

  // Activos e inactivos, con el estado de la membresía: la pantalla del
  // director reactiva desde acá (AB#268). `allActive` sigue para elegir
  // personas (docente de un grupo, alumnos), donde un inactivo no sirve.
  @Get('members')
  @ApiOperation({ summary: 'Miembros de la institución, activos e inactivos' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.list')
  @HttpCode(HttpStatus.OK)
  async getMembers(@Institution() institution: { uid: string }) {
    return this.userService.getMembers(institution.uid);
  }

  @AnySession()
  @Get('me')
  @ApiOperation({ summary: 'Obtener usuario actual' })
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async getCurrentUser(@CurrentUser() user: JwtPayload) {
    return this.userService.getMe(user.uid);
  }

  @Public()
  @Get('author/:uid')
  @ApiOperation({ summary: 'Obtener información del usuario como autor' })
  @HttpCode(HttpStatus.OK)
  async getInfoAuthor(@Param('uid', ParseUUIDPipe) uid: string) {
    return this.userService.getInfoAuthor(uid);
  }

  // `AuthGuard` agregado el 2026-08-25: devolvía el usuario completo a
  // cualquiera que conociera el UUID, sin sesión. El portafolio público sale de
  // `GET /user/author/:uid`, que sí es anónimo a propósito y devuelve solo lo
  // que se muestra de un artista. Con sesión, el perfil completo solo lo ven
  // la propia persona y su director; los demás reciben lo público (AB#264).
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.11.
  @AnySession()
  @Get(':uid')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Obtener usuario por UID' })
  @HttpCode(HttpStatus.OK)
  async getUser(
    @Param('uid', ParseUUIDPipe) uid: string,
    @CurrentUser('uid') requesterUid: string,
  ) {
    return this.userService.getUser(uid, requesterUid);
  }

  @AnySession()
  @Put('update')
  @ApiOperation({ summary: 'Actualizar usuario actual' })
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateCurrentUser(
    @CurrentUser() user: JwtPayload,
    @Body() body: UpdateUserDto,
  ) {
    return this.userService.updateOwnUser(user.uid, body);
  }

  // `PUT /user/:uid` y `PATCH /user/:uid/photo` (director editando a
  // otro) se eliminaron el 2026-08-24: el nombre, la foto, el usuario y la nota
  // son identidad de la persona, no datos administrativos de la institución.
  // Los edita su dueño desde /dashboard/profile y nadie más — tampoco un
  // super_admin. Lo único que la institución decide sobre un miembro es el
  // estado de su membresía, y para eso siguen `:uid/deactivate` y
  // `:uid/reactivate`. Ver obsidian/Modulos/Users.md § Permisos.

  @AnySession()
  @Patch('photo')
  @ApiOperation({ summary: 'Actualizar foto del usuario actual' })
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateCurrentUserPhoto(
    @CurrentUser() user: JwtPayload,
    @Body() body: UpdateUserPhotoDto,
  ) {
    return this.userService.updateOwnUserPhoto(user.uid, body);
  }

  @AnySession()
  @Patch('deactivate')
  @ApiOperation({ summary: 'Desactivar usuario actual' })
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async deactivateCurrentUser(@CurrentUser() user: JwtPayload) {
    return this.userService.deactivateOwnUser(user.uid);
  }

  @Patch(':uid/deactivate')
  @ApiOperation({
    summary: 'Desactivar usuario por UID (director de su institución)',
  })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.deactivate')
  @HttpCode(HttpStatus.OK)
  async deactivateUser(
    @Param('uid', ParseUUIDPipe) uid: string,
    @Institution() institution: { uid: string },
  ) {
    return this.userService.deactivateUserAsAdmin(uid, institution.uid);
  }

  @Patch(':uid/reactivate')
  @ApiOperation({ summary: 'Reactivar usuario (director de su institución)' })
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('members.deactivate')
  @HttpCode(HttpStatus.OK)
  async reactivateUser(
    @Param('uid', ParseUUIDPipe) uid: string,
    @Institution() institution: { uid: string },
  ) {
    return this.userService.reactivateUserAsAdmin(uid, institution.uid);
  }
}
