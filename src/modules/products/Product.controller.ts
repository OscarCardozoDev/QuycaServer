import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  NotFoundException,
  ParseUUIDPipe,
  Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { Institution } from 'src/decorators/institution.decorator';
import { CurrentUser } from 'src/decorators/currentUser';
import type {
  ActiveInstitution,
  AuthenticatedRequest,
} from 'src/interface/jwtPayload';
import {
  buildUploadOptions,
  VIDEO_MIME_EXTENSIONS,
  VIDEO_MAX_BYTES,
} from 'src/utils/mediaUpload';
import { VIDEO_ROOT } from 'src/utils/photosManagement';
import { ProductService } from './Product.service';
import {
  CreateProductDto,
  ApproveManyDto,
  UpdateProductStatusDto,
  UpdateProductDto,
  GetProductsDto,
  ReviewQueueQueryDto,
  RecentProductsQueryDto,
  ProductParamsDto,
  SetVideoDto,
  SetProductVisibilityDto,
} from './Product.dto';
import { AnyMember, Public, RequirePermission } from 'src/permissions/permissions';
import { FeatureGuard } from 'src/guards/feature.guard';
import { RequireFeature } from 'src/decorators/feature.decorator';

const VIDEO_UPLOAD_OPTIONS = buildUploadOptions({
  root: VIDEO_ROOT,
  folderPath: 'products',
  mimeExtensions: VIDEO_MIME_EXTENSIONS,
  maxBytes: VIDEO_MAX_BYTES,
});

@ApiTags('products')
@Controller('products')
export class ProductController {
  constructor(private readonly productsService: ProductService) {}

  // ─── CREATE ───────────────────────────────────────────────────────────────

  @Post('create')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  // `self-taught` e `independent` se agregaron el 2026-08-25: los dos roles sin
  // institución no aparecían en un solo @RequireContextRole de la API, así que
  // el artista que se registra solo --la persona para la que existe Quyca-- no
  // podía subir obra. Quien aprende produce.
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.13.
  @RequirePermission('products.author')
  @ApiOperation({ summary: 'Crear una obra' })
  async create(
    @Body() body: CreateProductDto,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.productsService.createProductUseCase({
      product: {
        name: body.name,
        description: body.description,
        price: body.price,
        madeAt: new Date(body.madeAt),
        groupId: body.groupId,
        releaseType: body.releaseType,
        metadata: body.metadata,
      },
      authors: body.authors,
      styles: body.styles,
      images: body.images,
      institutionId: institution.uid,
    });
  }

  // Fase 7, tarea 7.1 — `DRAFT` → `PENDING`. Recién acá se hacen cumplir los
  // invariantes (foto principal, pista si la categoría acepta AUDIO,
  // releaseType) que `create` no puede exigir de una sola vez.
  @Post(':uid/submit')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard, FeatureGuard)
  @RequirePermission('products.author')
  @RequireFeature('products_submit')
  @ApiOperation({
    summary:
      'Enviar la obra: DRAFT → PENDING, o APPROVED si el rol publica sin revisión',
  })
  async submit(
    @Param() params: ProductParamsDto,
    @CurrentUser('uid') userId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.submitProductUseCase(
      params.uid,
      userId,
      req.contextRole || '',
    );
  }

  // ─── READ ─────────────────────────────────────────────────────────────────
  // Público: alimenta la galería sin sesión. Se resuelve en Task 13.

  @Public()
  @Get('getAll')
  @ApiOperation({ summary: 'Obtener todos los productos paginadas' })
  async getAll(@Query() query: GetProductsDto) {
    return this.productsService.getAll(query);
  }

  @Public()
  @Get('getGalleryHome')
  @ApiOperation({ summary: 'Obtener obras para galería home' })
  async getGalleryHome(@Query() query: GetProductsDto) {
    return this.productsService.getGalleryHome(query);
  }

  // `GET /products/getGroup/:uid` se eliminó el 2026-08-24. Era público, sin
  // guards y sin filtro de estado: con solo tener el uid de un grupo devolvía
  // sus obras PENDING y REJECTED, feedback del docente incluido. La única
  // pantalla que lo usaba (ReviewArtWorks) necesita justamente ver las
  // pendientes, así que pasó a `GET /products/group/:uid`, que pide sesión y
  // membresía. Lo público del grupo son sus obras aprobadas, y eso ya lo
  // sirven la galería y el portafolio del autor.
  // Ver obsidian/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md

  @AnyMember()
  @Get('group/:uid')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({
    summary: 'Obras del grupo, acotadas a la institución activa',
  })
  async getGroupPrivate(
    @Param('uid', ParseUUIDPipe) groupId: string,
    @Query() query: GetProductsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.getAllByGroupPrivate(
      groupId,
      { uid, contextRole: req.contextRole || '' },
      query,
    );
  }

  // No lleva ':uid' en el path, así que no hay riesgo de que una ruta con
  // parámetro la capture primero — pero va declarada antes de 'getAuthor/:uid'
  // y 'get/:uid' de todas formas, por si alguna migra a un prefijo compartido.
  @AnyMember()
  @Get('mine')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Mis obras, en todos los estados' })
  async getMine(
    @CurrentUser('uid') uid: string,
    @Query() query: GetProductsDto,
  ) {
    return this.productsService.getMine(uid, query);
  }

  // Fase 6, tarea 6.3 — la mitad privada de la partición de `get/:uid`.
  // Cualquier estado, con `feedback`: es como se corrige una obra rechazada
  // tras el veredicto del docente (`UpdatePicture.tsx`). Autoría en el
  // `where` del service, no acá: 404 y no 403.
  @AnyMember()
  @Get('mine/:uid')
  @UseGuards(AuthGuard, TenantGuard)
  @ApiOperation({ summary: 'Mi obra por ID, en cualquier estado' })
  async getMineById(
    @Param() params: ProductParamsDto,
    @CurrentUser('uid') userId: string,
  ) {
    return this.productsService.getByIdPrivate(params.uid, userId);
  }

  // Una sola petición para la cola del inicio. Va antes de las rutas con
  // parámetro por si alguna migra a un prefijo compartido.
  @Get('review-queue')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.review')
  @ApiOperation({
    summary:
      'Cola de revisión: obras PENDING por revisar, la más antigua primero',
  })
  getReviewQueue(
    @Query() query: ReviewQueueQueryDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.getReviewQueue(
      { uid, contextRole: req.contextRole || '' },
      query,
    );
  }

  @Get('recent')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.moderate')
  @ApiOperation({
    summary: 'Últimas obras publicadas de la institución activa',
  })
  getRecent(@Query() query: RecentProductsQueryDto) {
    return this.productsService.getRecent(query);
  }

  // El revisor abre la obra entera (pistas, letra, video, ficha) antes de
  // aprobarla. `mine/:uid` no le sirve: filtra por autoría y le da 404.
  @Get('review/:uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.review')
  @ApiOperation({
    summary: 'Obra por ID para revisarla, en cualquier estado salvo DRAFT',
  })
  async getForReview(
    @Param() params: ProductParamsDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.getByIdForReview(params.uid, {
      uid,
      contextRole: req.contextRole || '',
    });
  }

  @Public()
  @Get('getAuthor/:uid')
  @ApiOperation({ summary: 'Obtener obras por autor' })
  async getAllByAuthor(
    @Param('uid', ParseUUIDPipe) authorId: string,
    @Query() query: GetProductsDto,
  ) {
    return this.productsService.getAllByAuthor(authorId, query);
  }

  // Fase 6, tarea 6.3 — antes era `{ uid }` a secas, sin `@UseGuards` y con
  // `include` (fila completa: `feedback`, `status` incluidos). Ver
  // `Product.service.ts#getByIdPublic`.
  @Public()
  @Get('get/:uid')
  @ApiOperation({ summary: 'Obtener obra APPROVED por ID (pública)' })
  async getById(@Param() params: ProductParamsDto) {
    const product = await this.productsService.getByIdPublic(params.uid);
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  // ─── UPDATE ───────────────────────────────────────────────────────────────

  // El docente revisa las obras de sus grupos; el director no aprueba, modera
  // lo publicado (AB#63, AB#64).
  @Put('approveMany')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.review')
  @ApiOperation({ summary: 'Aprobar varias obras seleccionadas a la vez' })
  approveManyProducts(
    @Body() dto: ApproveManyDto,
    @CurrentUser('uid') uid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.approveMany(dto.productIds, {
      uid,
      contextRole: req.contextRole || '',
    });
  }

  @Patch('status/:uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.review')
  @ApiOperation({ summary: 'Aprobar o negar una obra individual' })
  updateProductStatus(
    @Param('uid', new ParseUUIDPipe()) uid: string,
    @Body() dto: UpdateProductStatusDto,
    @CurrentUser('uid') reviewerUid: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.productsService.updateStatus({
      uid,
      status: dto.status,
      feedback: dto.feedback,
      reviewerUid,
      contextRole: req.contextRole || '',
    });
  }

  // ─── MODERACIÓN (AB#64) ───────────────────────────────────────────────────

  @Patch(':uid/visibility')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.moderate')
  @ApiOperation({ summary: 'Ocultar o mostrar una obra publicada' })
  setVisibility(
    @Param() params: ProductParamsDto,
    @Body() dto: SetProductVisibilityDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.productsService.setVisibility(params.uid, dto.hidden, uid);
  }

  @Delete(':uid/moderate')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.moderate')
  @ApiOperation({ summary: 'Dar de baja una obra publicada (baja lógica)' })
  moderateRemove(@Param() params: ProductParamsDto, @CurrentUser('uid') uid: string) {
    return this.productsService.moderateRemove(params.uid, uid);
  }

  @Put('update/:uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  // `self-taught` e `independent` se agregaron el 2026-08-25: los dos roles sin
  // institución no aparecían en un solo @RequireContextRole de la API, así que
  // el artista que se registra solo --la persona para la que existe Quyca-- no
  // podía subir obra. Quien aprende produce.
  // Ver obsidian/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §3.13.
  @RequirePermission('products.author')
  @ApiOperation({ summary: 'Actualizar una obra' })
  async update(
    @Param() params: ProductParamsDto,
    @Body() body: UpdateProductDto,
    @CurrentUser('uid') userId: string,
  ) {
    return this.productsService.updateProductUseCase({
      productId: params.uid,
      userId,
      data: {
        name: body.name,
        description: body.description,
        price: body.price,
        madeAt: body.madeAt ? new Date(body.madeAt) : undefined,
        releaseType: body.releaseType,
        metadata: body.metadata,
      },
      authors: body.authors,
      styles: body.styles,
      images: body.images,
    });
  }

  // ─── VIDEO ────────────────────────────────────────────────────────────────
  // Fase 6, tarea 6.1 — guarda G11. Una sola ruta para los dos caminos: link
  // externo (JSON, `body.videoUrl`) o archivo propio (multipart, `video`).
  // `FileInterceptor` no toca una request que no sea multipart —
  // `multer.single()` deja pasar el body ya parseado por `bodyParser.json`
  // sin intervenir— así que los dos casos conviven en el mismo handler.

  @Put(':uid/video')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.author')
  @UseInterceptors(FileInterceptor('video', VIDEO_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Fijar el video de la obra: link externo o archivo propio',
  })
  async setVideo(
    @Param() params: ProductParamsDto,
    @Body() body: SetVideoDto,
    @UploadedFile() video: Express.Multer.File | undefined,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.productsService.setVideo({
      productId: params.uid,
      userId,
      videoUrl: body.videoUrl,
      video,
      // Fase 8, tarea 8.1 — la cuota la arma el controller desde
      // `ActiveInstitution` (ya resuelta por TenantGuard), nunca el body.
      storageQuota: {
        institutionId: institution.uid,
        usedBytes: institution.storageUsedBytes,
        maxMb: institution.subscriptionPlan.maxStorageMb,
      },
    });
  }

  @Delete(':uid/video')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.author')
  @ApiOperation({ summary: 'Borrar el video de la obra' })
  async deleteVideo(
    @Param() params: ProductParamsDto,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.productsService.deleteVideo(params.uid, userId, institution.uid);
  }

  // ─── DELETE ───────────────────────────────────────────────────────────────
  // Tarea 0.5 — solo borra un DRAFT propio. Una obra ya enviada a revisión
  // no se borra por acá (400, ver Product.service.ts#deleteProduct).

  @Delete(':uid')
  @UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
  @RequirePermission('products.author')
  @ApiOperation({ summary: 'Borrar un borrador (DRAFT) propio' })
  async remove(
    @Param() params: ProductParamsDto,
    @CurrentUser('uid') userId: string,
    @Institution() institution: ActiveInstitution,
  ) {
    return this.productsService.deleteProduct(
      params.uid,
      userId,
      institution.uid,
    );
  }
}
