import { NotFoundException } from '@nestjs/common';
import { tenantStorage } from 'src/tenant/tenant-context';
import { ProductService } from '../Product.service';

const DOCENTE = { uid: 'doc', contextRole: 'institutional' };

describe('ProductService.getByIdForReview — el revisor ve la obra entera', () => {
  let service: ProductService;
  let seenBypass: boolean | undefined;
  let seenWhere: Record<string, unknown> | undefined;
  let result: unknown;

  beforeEach(() => {
    seenBypass = undefined;
    seenWhere = undefined;
    result = { uid: 'p-1' };
    const prismaMock = {
      products: {
        findFirst: jest.fn((args: { where: Record<string, unknown> }) => {
          seenBypass = tenantStorage.getStore()?.bypass;
          seenWhere = args.where;
          return Promise.resolve(result);
        }),
      },
    };
    service = new ProductService(prismaMock as any, {} as any);
  });

  const run = (fn: () => Promise<unknown>) =>
    tenantStorage.run({ institutionId: 'inst-1', bypass: false }, fn);

  it('corre sin bypass — la institución la inyecta la extensión', async () => {
    await run(() => service.getByIdForReview('p-1', DOCENTE));
    expect(seenBypass).toBe(false);
  });

  it('no filtra por autoría: el revisor no es autor', async () => {
    await run(() => service.getByIdForReview('p-1', DOCENTE));
    expect(seenWhere).not.toHaveProperty('authors');
    expect(seenWhere?.uid).toBe('p-1');
  });

  it('un DRAFT no se revisa', async () => {
    await run(() => service.getByIdForReview('p-1', DOCENTE));
    expect(seenWhere?.status).toEqual({ not: 'DRAFT' });
  });

  it('el docente solo abre obras de los grupos a su cargo (AB#63)', async () => {
    await run(() => service.getByIdForReview('p-1', DOCENTE));
    expect(seenWhere?.group).toEqual({ profesorId: 'doc' });
  });

  it('el Curador revisa toda la cola, sin recorte por grupo', async () => {
    await run(() =>
      service.getByIdForReview('p-1', { uid: 'cur', contextRole: 'quyca_curator' }),
    );
    expect(seenWhere).not.toHaveProperty('group');
  });

  it('si no existe (u es de otra institución) responde 404', async () => {
    result = null;
    await expect(run(() => service.getByIdForReview('p-1', DOCENTE))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
