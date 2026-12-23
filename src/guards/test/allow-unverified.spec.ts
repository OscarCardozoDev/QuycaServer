import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * Las únicas rutas que aceptan una sesión sin verificar el correo. Agregar una
 * acá es una decisión de seguridad: quien se registra con un correo ajeno
 * también las puede llamar.
 */
const ALLOWED = [
  "Auth.controller.ts Get('onboarding')",
  "Auth.controller.ts Post('send-code')",
  "Auth.controller.ts Post('verify-code')",
];

describe('@AllowUnverified()', () => {
  it('solo la llevan las tres rutas del registro', () => {
    const root = join(__dirname, '../../modules');
    const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.controller.ts'))
      .flatMap((f) => {
        const source = readFileSync(join(root, f), 'utf8');
        return source
          .split('@AllowUnverified()')
          .slice(1)
          .map((rest) => `${f.split(/[\\/]/).pop()} ${/@((?:Get|Post|Put|Patch|Delete)\([^)]*\))/.exec(rest)?.[1]}`);
      });
    expect(found.sort()).toEqual(ALLOWED);
  });
});
