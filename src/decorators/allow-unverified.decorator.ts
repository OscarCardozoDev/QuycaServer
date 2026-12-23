import { SetMetadata } from '@nestjs/common';

export const ALLOW_UNVERIFIED_KEY = 'allowUnverified';

/**
 * La ruta acepta una sesión con el correo sin verificar. `AuthGuard` lo exige
 * en todas las demás. La lista está congelada en `allow-unverified.spec.ts`:
 * ver documentacion/Decisiones/Correo-Verificado-en-AuthGuard.md.
 */
export const AllowUnverified = () => SetMetadata(ALLOW_UNVERIFIED_KEY, true);
