import { SetMetadata } from '@nestjs/common';

export const SKIP_AUDIT_KEY = 'skipAudit';

/**
 * La ruta no deja registro en `audit_events`. Para escrituras que no son un
 * cambio de una persona (marcar notificaciones como leídas, rotar el token) o
 * que registran por su cuenta en `auth_events` (login, logout, contraseña).
 */
export const SkipAudit = () => SetMetadata(SKIP_AUDIT_KEY, true);
