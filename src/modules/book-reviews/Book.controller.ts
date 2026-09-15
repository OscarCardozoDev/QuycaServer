import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { Institution } from 'src/decorators/institution.decorator';
import type { Institution as InstitutionModel } from 'src/generated/prisma/client';
import { BookService } from './Book.service';
import {
  BookParamsDto,
  SearchBooksDto,
  GetOrCreateBookDto,
  UpdateBookDto,
  UpdateBookIdentityDto,
} from './Book.dto';

@ApiTags('books')
@Controller('books')
@UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
@RequireContextRole('student', 'self-taught')
export class BookController {
  constructor(private readonly bookService: BookService) {}

  /**
   * Los seis roles, no los dos de la clase.
   *
   * El alumno la usa como autocompletado al fichar un libro; el docente y la
   * institución la usan para ENCONTRAR el libro que van a corregir en
   * `PATCH /books/:uid/identity`. Sin esta ampliación esa pantalla recibe 403
   * en su propia búsqueda y no puede hacer nada.
   *
   * No expone nada privado: título, autor y género de los libros de la
   * institución. Las RESEÑAS, que sí son privadas, viven en otro controlador
   * y siguen siendo solo del alumno.
   */
  @Get()
  @RequireContextRole(
    'student',
    'self-taught',
    'rector',
    'coordinator',
    'institutional',
    'independent',
  )
  @ApiOperation({
    summary: 'Buscar libros por título o autor (autocompletado)',
  })
  search(@Query() query: SearchBooksDto) {
    return this.bookService.search(query.q ?? '');
  }

  @Post()
  @ApiOperation({
    summary: 'Registrar un libro, o reutilizar el que ya existe',
  })
  getOrCreate(
    @Body() body: GetOrCreateBookDto,
    @Institution() institution: InstitutionModel,
  ) {
    return this.bookService.getOrCreate({
      title: body.title,
      author: body.author,
      genre: body.genre,
      publishedAt: body.publishedAt,
      pages: body.pages,
      coverPhotoId: body.coverPhotoId,
      institutionId: institution.uid,
    });
  }

  @Patch(':uid')
  @ApiOperation({
    summary: 'Completar género, año, páginas o portada de un libro ya registrado',
  })
  updateOne(@Param() params: BookParamsDto, @Body() body: UpdateBookDto) {
    return this.bookService.updateOne(params.uid, {
      genre: body.genre,
      publishedAt: body.publishedAt,
      pages: body.pages,
      coverPhotoId: body.coverPhotoId,
    });
  }

  /**
   * El título y el autor son la identidad de un libro que comparten TODOS los
   * que lo reseñaron, así que no los corrige quien pasa por ahí: los corrige
   * el docente o la institución.
   *
   * El decorador de método pisa al de la clase — `ContextRoleGuard` resuelve
   * con `getAllAndOverride([getHandler(), getClass()])` — así que acá NO
   * entran `student` ni `self-taught`.
   */
  @Patch(':uid/identity')
  @RequireContextRole('rector', 'coordinator', 'institutional', 'independent')
  @ApiOperation({
    summary: 'Corregir el título o el autor de un libro (docente o institución)',
  })
  updateIdentity(
    @Param() params: BookParamsDto,
    @Body() body: UpdateBookIdentityDto,
  ) {
    return this.bookService.updateIdentity(params.uid, {
      title: body.title,
      author: body.author,
    });
  }
}
