import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateTrackDto, UpdateTrackDto } from '../Track.dto';

/**
 * Fase 5, tarea 5.1 — criterio 3, la mitad de DTO: `trackNo` no es un campo
 * de `CreateTrackDto`. El `ValidationPipe` global (`main.ts`) corre con
 * `whitelist: true, forbidNonWhitelisted: true`, así que un cliente que
 * agregue `trackNo` al multipart no lo ve ignorado silenciosamente — el
 * request entero se rechaza con 400. La otra mitad (el servidor calcula
 * `max + 1`) está en `Track.create.spec.ts`.
 *
 * Fase 0, tarea 0.1: en multipart todo campo de texto llega como `string`,
 * así que `durationSec` necesita `@Type(() => Number)` o `@IsNumber()`
 * siempre falla. Se prueba acá contra el DTO real, no contra un mock.
 */
describe('CreateTrackDto', () => {
  // Mismas dos opciones que el ValidationPipe global (main.ts): whitelist
  // por sí sola solo ESTRIPA el campo desconocido en silencio.
  // forbidNonWhitelisted es lo que lo convierte en error — necesita las dos.
  const validate_ = (plain: Record<string, unknown>) =>
    validate(plainToInstance(CreateTrackDto, plain), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('un título válido, sin más campos, no tiene errores', async () => {
    const errors = await validate_({ title: 'Intro' });
    expect(errors).toHaveLength(0);
  });

  it('trackNo en el body se rechaza — no es un campo whitelisteado', async () => {
    const errors = await validate_({ title: 'Intro', trackNo: 99 });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.property === 'trackNo')).toBe(true);
  });

  // Fase 8, tarea 8.1 — el tope de almacenamiento lo provee el guard
  // (`ActiveInstitution`), nunca el DTO: mismo criterio que `trackNo`, y la
  // misma regla que ya cubre `maxGroups` en `CreateGroupDto`.
  it('maxStorageMb en el body se rechaza — no es un campo whitelisteado', async () => {
    const errors = await validate_({ title: 'Intro', maxStorageMb: 999_999 });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.property === 'maxStorageMb')).toBe(true);
  });

  it('durationSec llega como string (multipart) y se transforma a number', async () => {
    const dto = plainToInstance(CreateTrackDto, {
      title: 'Intro',
      durationSec: '215',
    });
    expect(dto.durationSec).toBe(215);

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('durationSec no numérico falla la validación', async () => {
    const dto = plainToInstance(CreateTrackDto, {
      title: 'Intro',
      durationSec: 'no-es-un-numero',
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'durationSec')).toBe(true);
  });

  it('title falta → error de validación', async () => {
    const errors = await validate_({});
    expect(errors.some((e) => e.property === 'title')).toBe(true);
  });

  it('title por encima de VarChar(100) falla', async () => {
    const errors = await validate_({ title: 'x'.repeat(101) });
    expect(errors.some((e) => e.property === 'title')).toBe(true);
  });
});

describe('UpdateTrackDto', () => {
  it('todos los campos son opcionales: un body vacío no tiene errores', async () => {
    const errors = await validate(plainToInstance(UpdateTrackDto, {}));
    expect(errors).toHaveLength(0);
  });

  it('trackNo tampoco es un campo de UpdateTrackDto', async () => {
    const errors = await validate(
      plainToInstance(UpdateTrackDto, { trackNo: 1 }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    expect(errors.some((e) => e.property === 'trackNo')).toBe(true);
  });
});
