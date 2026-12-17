import { Request } from 'express';
import type { Institution, SubscriptionPlan } from 'src/generated/prisma/client';

export interface JwtPayload {
  sub: string;
  uid: string;
  userTypeId?: string | null;
  iat?: number;
  exp?: number;
}

/**
 * La institución activa tal como la deja `TenantGuard` en el request y la
 * devuelve el decorador `@Institution()`: siempre con su plan incluido, porque
 * el guard la consulta con `include: { subscriptionPlan: true }`.
 *
 * Existe para no repetir la intersección en cada firma de controller. Antes
 * estaba escrita a mano 17 veces y una sola de esas lee `subscriptionPlan`.
 */
export type ActiveInstitution = Institution & { subscriptionPlan: SubscriptionPlan };

/** Quien actúa: uid del JWT y el rol que dejó el guard en la institución activa. */
export interface ActorContext {
  uid: string;
  contextRole: string;
}

export interface AuthenticatedRequest extends Request {
  user: JwtPayload;
  institutionSlug?: string | null;
  institution?: ActiveInstitution;
  contextRole?: string;
  /** Rol en `quyca-platform`, lo deja `PlatformPermissionGuard`. */
  platformRole?: string;
  /** Nombre de quien actúa, lo deja `AuthGuard` para el registro de auditoría. */
  auditActorName?: string;
}
