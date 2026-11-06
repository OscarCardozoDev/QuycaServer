import {
  Body,
  Controller,
  Param,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { PhotosService } from './Photos.service';
import { CreatePhotoDto, PhotoParamsDto } from './Photos.dto';
import { AuthGuard } from 'src/guards/jwt.guard';
import { AnySession, Public } from 'src/permissions/permissions';

@ApiTags('photos')
@Controller('photos')
export class PhotosController {
  constructor(private readonly photosService: PhotosService) {}

  @Public()
  @Get('get/:uid')
  @ApiOperation({ summary: 'Obtener foto por UID' })
  async getPhoto(@Param() params: PhotoParamsDto) {
    return this.photosService.getPhotoUseCase(params.uid);
  }

  // `AuthGuard` agregado el 2026-08-25: escribir una foto era anónimo. Alcanza
  // con exigir sesión: la foto sola no dice de quién es --se ata a una obra, a
  // una lección o a un evento por la tabla puente-- así que el rol lo pone el
  // endpoint que la consume, no éste.
  //
  // `PUT /photos/edit/:uid` se eliminó el 2026-11-05 (AB#164): sobrescribía la
  // foto de cualquiera con solo tener sesión y ninguna pantalla lo usaba.
  // Cambiar una foto es subir una nueva desde el endpoint de su dueño
  // (`PATCH /user/photo`, la edición de la obra o del evento).
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.11.
  @AnySession()
  @Post('create')
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Crear foto' })
  async createPhoto(@Body() body: CreatePhotoDto) {
    return this.photosService.createPhotoUseCase(body);
  }
}
