import { ExecutionContext } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateChapterDto } from '../Chapter.dto';
import { SqlInjectionGuard } from 'src/guards/sql.guard';

// Lo que manda el temario del creador al agregar un capítulo solo con título:
// `toStoredContent(emptyValue())` del cliente, copiado tal cual.
const EMPTY_YOOPTA =
  '{"94a7bdc0-4d21-4b50-bfdb-07f04617ad11":{"id":"94a7bdc0-4d21-4b50-bfdb-07f04617ad11",' +
  '"value":[{"id":"bdbb10ca-f8b8-409b-ad6f-7373ab564cc2","type":"paragraph","children":[{"text":""}],' +
  '"props":{"nodeType":"block"}}],"type":"Paragraph","meta":{"order":0,"depth":0}}}';

describe('Crear un capítulo solo con título (contenido vacío de Yoopta)', () => {
  const body = { title: 'Las cuerdas', contentMd: EMPTY_YOOPTA };

  it('CreateChapterDto lo acepta', async () => {
    const errors = await validate(plainToInstance(CreateChapterDto, body));
    expect(errors).toEqual([]);
  });

  it('SqlInjectionGuard lo deja pasar', () => {
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({
          body,
          query: {},
          params: {},
          url: '/lessons/x/chapters',
          ip: '::1',
        }),
      }),
    } as unknown as ExecutionContext;
    expect(new SqlInjectionGuard().canActivate(ctx)).toBe(true);
  });
});
