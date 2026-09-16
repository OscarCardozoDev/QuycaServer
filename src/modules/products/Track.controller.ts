import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import { CurrentUser } from 'src/decorators/currentUser';
import type { ActiveInstitution } from 'src/interface/jwtPayload';
import { buildUploadOptions } from 'src/utils/mediaUpload';
import { AUDIO_ROOT } from 'src/utils/photosManagement';
import { AUDIO_MIME_EXTENSIONS, MAX_AUDIO_BYTES } from 'src/utils/audioDecoder';
import { TrackService } from './Track.service';
import {
  CreateTrackDto,
  UpdateTrackDto,
  ReorderTracksDto,
  UpdateTrackAuthorsDto,
  GetPublicTracksDto,
} from './Track.dto';

// Mismos cuatro roles que `POST /products/create` y `PUT /products/update/:uid`:
// los que producen obra. Ver Product.controller.ts.
const TRACK_ROLES = [
  'student',
  'institutional',
  'self-taught',
  'independent',
] as const;

const TRACK_UPLOAD_OPTIONS = buildUploadOptions({
  root: AUDIO_ROOT,
  folderPath: 'products',
  mimeExtensions: AUDIO_MIME_EXTENSIONS,
  maxBytes: MAX_AUDIO_BYTES,
});

/**
 * Fase 5 — API de pistas. Rutas repartidas entre `/products/:uid/tracks` (el
 * padre) y `/tracks/:uid` (la pista, que se consulta por su propio uid —
 * guarda G1 de `Track` en `SCOPED_MODELS`). `@Controller()` sin prefijo,
 * mismo patrón que `CategoriesController`.
 */
@ApiTags('tracks')
@Controller()
export class TrackController {
  constructor(private readonly trackService: TrackService) {}

  // Fase 6, tarea 6.2 — guarda G9. Pública, sin sesión: `TrackService` la
  // envuelve en `runWithoutTenant()` y filtra `product.status === 'APPROVED'`
  // en el `where`. Declarada antes de `tracks/:uid/authors` y compañía por
  // prolijidad; no hay riesgo de colisión: `Track` no tiene un GET por `:uid`.
  @Get('tracks/public')
  @ApiOperation({
    summary: 'Biblioteca musical pública: pistas de lanzamientos aprobados',
  })
  async getPublicTracks(@Query() query: GetPublicTracksDto) {
    return this.trackService.getPublicTracks(query);
  }

  @Post('products/:uid/tracks')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequireContextRole(...TRACK_ROLES)
  @UseInterceptors(FileInterceptor('audio', TRACK_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Agregar una pista al lanzamiento (una por request)',
  })
  async createTrack(
    @Param('uid') productId: string,
    @Body() body: CreateTrackDto,
    @UploadedFile() audio: Express.Multer.File | undefined,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.trackService.createTrack({
      productId,
      userId,
      title: body.title,
      durationSec: body.durationSec,
      lyrics: body.lyrics,
      audio,
      // Fase 8, tarea 8.1 — la cuota la arma el controller desde
      // `ActiveInstitution` (ya resuelta por TenantGuard), nunca el body.
      storageQuota: {
        institutionId: institution.uid,
        usedBytes: institution.storageUsedBytes,
        maxMb: institution.subscriptionPlan.maxStorageMb,
      },
    });
  }

  @Patch('tracks/:uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequireContextRole(...TRACK_ROLES)
  @UseInterceptors(FileInterceptor('audio', TRACK_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Editar una pista: título, letra o reemplazar el audio',
  })
  async updateTrack(
    @Param('uid') trackId: string,
    @Body() body: UpdateTrackDto,
    @UploadedFile() audio: Express.Multer.File | undefined,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.trackService.updateTrack({
      trackId,
      userId,
      title: body.title,
      durationSec: body.durationSec,
      lyrics: body.lyrics,
      audio,
      // Fase 8, tarea 8.1 — la cuota la arma el controller desde
      // `ActiveInstitution` (ya resuelta por TenantGuard), nunca el body.
      storageQuota: {
        institutionId: institution.uid,
        usedBytes: institution.storageUsedBytes,
        maxMb: institution.subscriptionPlan.maxStorageMb,
      },
    });
  }

  @Delete('tracks/:uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequireContextRole(...TRACK_ROLES)
  @ApiOperation({
    summary: 'Borrar una pista: archivo del disco y renumerar 1..N',
  })
  async deleteTrack(
    @Param('uid') trackId: string,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.trackService.deleteTrack(trackId, userId, institution.uid);
  }

  @Put('tracks/:uid/authors')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequireContextRole(...TRACK_ROLES)
  @ApiOperation({
    summary: 'Reemplazar la lista completa de autores de una pista',
  })
  async setAuthors(
    @Param('uid') trackId: string,
    @Body() body: UpdateTrackAuthorsDto,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.trackService.setAuthors({
      trackId,
      userId,
      institutionId: institution.uid,
      authors: body.authors,
    });
  }

  @Put('products/:uid/tracks/reorder')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequireContextRole(...TRACK_ROLES)
  @ApiOperation({ summary: 'Reordenar las pistas del lanzamiento' })
  async reorder(
    @Param('uid') productId: string,
    @Body() body: ReorderTracksDto,
    @CurrentUser('uid') userId: string,
  ) {
    return this.trackService.reorder({ productId, userId, uids: body.uids });
  }
}
