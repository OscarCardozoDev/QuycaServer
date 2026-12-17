import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuditTarget } from 'src/modules/audit/audit.types';

/**
 * Contexto de auditoría de un request. Lo abre `AuditInterceptor` alrededor
 * del controlador; vive aparte del de tenant porque `runWithoutTenant()`
 * reemplaza aquel store y se llevaría el objetivo.
 */
export const auditStorage = new AsyncLocalStorage<{ target?: AuditTarget }>();

/**
 * El objeto que cambió, con su nombre al momento del cambio. Se llama desde el
 * servicio con el objeto ya cargado; en un `DELETE`, antes de borrarlo. Fuera
 * de un request (scripts, crons) no hace nada.
 */
export function setAuditTarget(target: {
  type: string;
  id: string;
  label?: string | null;
}): void {
  const store = auditStorage.getStore();
  if (store)
    store.target = {
      type: target.type,
      id: target.id,
      label: target.label ?? null,
    };
}
