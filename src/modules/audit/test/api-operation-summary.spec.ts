import 'reflect-metadata';
import { readdirSync } from 'fs';
import { join } from 'path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { SKIP_AUDIT_KEY } from 'src/decorators/skip-audit.decorator';

/**
 * La acción de cada registro de auditoría es el resumen de `@ApiOperation`.
 * Una ruta de escritura sin él quedaría registrada como "POST /ruta". Carga
 * todos los `*.controller.ts`: un controlador nuevo entra solo.
 */
const WRITES = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);
const SRC = join(__dirname, '../../..');

type Controller = { name: string; prototype: Record<string, unknown> };

function controllers(): Controller[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.controller.ts') && !f.includes('test'))
    .flatMap((f) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- carga dinámica: entra todo controlador nuevo
      const mod = require(join(SRC, f)) as Record<string, unknown>;
      return Object.values(mod);
    })
    .filter(
      (c): c is Controller =>
        typeof c === 'function' && Reflect.hasMetadata(PATH_METADATA, c),
    );
}

describe('resúmenes de @ApiOperation', () => {
  it('encuentra los controladores', () => {
    expect(controllers().length).toBeGreaterThan(20);
  });

  it('toda ruta de escritura auditada tiene resumen', () => {
    const missing: string[] = [];
    for (const controller of controllers()) {
      const proto = controller.prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as
          | RequestMethod
          | undefined;
        if (method === undefined || !WRITES.has(method)) continue;
        if (
          Reflect.getMetadata(SKIP_AUDIT_KEY, handler) ||
          Reflect.getMetadata(SKIP_AUDIT_KEY, controller)
        )
          continue;
        const op = Reflect.getMetadata(DECORATORS.API_OPERATION, handler) as
          | { summary?: string }
          | undefined;
        if (!op?.summary?.trim()) missing.push(`${controller.name}.${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
