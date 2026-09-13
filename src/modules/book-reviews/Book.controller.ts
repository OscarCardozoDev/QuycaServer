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
} from './Book.dto';

@ApiTags('books')
@Controller('books')
@UseGuards(AuthGuard, TenantGuard, ContextRoleGuard)
@RequireContextRole('student', 'self-taught')
export class BookController {
  constructor(private readonly bookService: BookService) {}

  @Get()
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
      institutionId: institution.uid,
    });
  }

  @Patch(':uid')
  @ApiOperation({
    summary: 'Completar género, año o páginas de un libro ya registrado',
  })
  updateOne(@Param() params: BookParamsDto, @Body() body: UpdateBookDto) {
    return this.bookService.updateOne(params.uid, {
      genre: body.genre,
      publishedAt: body.publishedAt,
      pages: body.pages,
    });
  }
}
