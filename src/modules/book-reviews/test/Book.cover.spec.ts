import { BookService } from '../Book.service';
import type { PrismaService } from 'src/prisma/prisma.service';

/**
 * `POST /books` aceptaba `coverPhotoId` en el DTO y lo tiraba: el controller
 * enumeraba los campos a mano y no lo reenviaba, así que un libro registrado
 * con portada la perdía en silencio. Se arregló el 2026-09-14 haciendo que el
 * controller lo pase y que el servicio lo use.
 *
 * Estos casos cubren la regla que hace que el arreglo sea seguro: la portada
 * se pone al crear y se completa si falta, pero NUNCA pisa la que ya está.
 * Dos estudiantes registrando el mismo libro es el caso normal del módulo.
 */
describe('BookService.getOrCreate — la portada', () => {
  function makeService(upsertResult: Record<string, unknown>) {
    const upsert = jest.fn().mockResolvedValue(upsertResult);
    const update = jest.fn().mockResolvedValue({ ...upsertResult, updated: true });
    const prisma = { book: { upsert, update } } as unknown as PrismaService;
    return { service: new BookService(prisma), upsert, update };
  }

  const input = {
    title: 'El túnel',
    author: 'Ernesto Sábato',
    institutionId: 'inst-1',
    coverPhotoId: 'photo-nueva',
  };

  it('manda coverPhotoId en el create del upsert', async () => {
    const { service, upsert } = makeService({
      uid: 'book-1',
      genre: null,
      publishedAt: null,
      pages: null,
      coverPhotoId: 'photo-nueva',
    });

    await service.getOrCreate(input);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].create).toMatchObject({
      coverPhotoId: 'photo-nueva',
    });
  });

  it('completa la portada de un libro que no tenía ninguna', async () => {
    const { service, update } = makeService({
      uid: 'book-1',
      genre: 'Novela',
      publishedAt: 1948,
      pages: 158,
      coverPhotoId: null,
    });

    await service.getOrCreate(input);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data).toMatchObject({
      coverPhoto: { connect: { uid: 'photo-nueva' } },
    });
  });

  it('NO pisa la portada que ya tenía el libro', async () => {
    const { service, update } = makeService({
      uid: 'book-1',
      genre: 'Novela',
      publishedAt: 1948,
      pages: 158,
      coverPhotoId: 'photo-del-primero',
    });

    await service.getOrCreate(input);

    expect(update).not.toHaveBeenCalled();
  });

  it('sin coverPhotoId no toca nada de la portada', async () => {
    const { service, upsert, update } = makeService({
      uid: 'book-1',
      genre: 'Novela',
      publishedAt: 1948,
      pages: 158,
      coverPhotoId: null,
    });

    await service.getOrCreate({
      title: 'El túnel',
      author: 'Ernesto Sábato',
      institutionId: 'inst-1',
    });

    expect(upsert.mock.calls[0][0].create.coverPhotoId).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });
});
