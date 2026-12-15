import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetVideoDto } from '../Product.dto';

/**
 * Fase 6, tarea 6.1 — guarda G11. Un `javascript:` o un host fuera de
 * YouTube/Vimeo se rechaza acá, en el DTO — antes de que el servicio o el
 * frontend lleguen a embeber el link en un iframe.
 * Ver documentacion/Decisiones/Validacion-de-Entradas.md.
 */
async function errorsFor(videoUrl: unknown) {
  const dto = plainToInstance(SetVideoDto, { videoUrl });
  return validate(dto);
}

describe('SetVideoDto — @IsUrl + lista blanca de hosts (guarda G11)', () => {
  it('acepta un link de YouTube', async () => {
    expect(
      await errorsFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    ).toHaveLength(0);
  });

  it('acepta un link corto de YouTube (youtu.be)', async () => {
    expect(await errorsFor('https://youtu.be/dQw4w9WgXcQ')).toHaveLength(0);
  });

  it('acepta un link de Vimeo', async () => {
    expect(await errorsFor('https://vimeo.com/76979871')).toHaveLength(0);
  });

  it('rechaza javascript: — el caso que motiva G11', async () => {
    const errors = await errorsFor('javascript:alert(document.cookie)');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rechaza un host fuera de la lista blanca', async () => {
    const errors = await errorsFor('https://evil.com/video.mp4');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rechaza http (no https) aunque el host esté permitido', async () => {
    const errors = await errorsFor('http://www.youtube.com/watch?v=abc');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rechaza un host que empieza igual pero es otro dominio', async () => {
    // no-youtube.com NO es un subdominio de youtube.com
    const errors = await errorsFor('https://youtube.com.evil.com/watch');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('undefined es válido — el archivo propio no manda videoUrl', async () => {
    expect(await errorsFor(undefined)).toHaveLength(0);
  });

  // Fase 8, tarea 8.1 — el tope de almacenamiento lo provee el guard
  // (`ActiveInstitution`), nunca el DTO: mismo criterio que `trackNo` en
  // `CreateTrackDto` y que `maxGroups` en `CreateGroupDto`.
  it('maxStorageMb en el body se rechaza — no es un campo whitelisteado', async () => {
    const dto = plainToInstance(SetVideoDto, {
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      maxStorageMb: 999_999,
    });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });

    expect(errors.some((e) => e.property === 'maxStorageMb')).toBe(true);
  });
});
