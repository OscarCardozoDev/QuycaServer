import { ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuditService } from 'src/modules/audit/Audit.service';
import type { AuthEventKind } from 'src/modules/audit/audit.types';

// Un 429 en estas rutas es un intento bloqueado: va a `auth_events`, agrupado.
const BLOCKED_KIND: Record<string, AuthEventKind> = {
  login: 'login_failed',
  resetPassword: 'password_code_failed',
};

// Se cuenta por email (`body.mail` o `body.email`) y no por IP.
//
// El producto se despliega en laboratorios de universidad: treinta
// estudiantes detrás de un NAT salen a internet con una sola IP pública. Un
// límite "5 intentos de login por IP cada 5 minutos" bloquearía a la clase
// entera en el primer minuto de la práctica. La fuerza bruta ataca UNA
// cuenta, así que contar por `body.mail` limita exactamente eso y deja pasar
// a los treinta estudiantes, cada uno con su propio contador. El hueco que
// deja esto — un atacante rociando 1000 emails distintos desde una sola IP —
// lo tapa la zona `auth` de nginx (Fase 2), que sí cuenta por IP. Ver
// documentacion/Raw/Planes/2026-09-01-rate-limiting.md, sección 2.2.
//
// ponytail: el contador vive en memoria (storage default del módulo) y hoy
// hay un solo contenedor backend, así que es exacto. El día que haya N
// réplicas el límite efectivo se multiplica por N y hay que mover el storage
// a un `redis-cache` SEPARADO de `redis-auth` (ver 2.3 del plan y
// documentacion/Decisiones/Almacenamiento-de-Refresh-Tokens.md).
@Injectable()
export class AccountThrottlerGuard extends ThrottlerGuard {
  // Por propiedad: el constructor de ThrottlerGuard es de la librería.
  @Inject(AuditService) private readonly audit!: AuditService;

  protected async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const kind =
      context.getClass().name === 'AuthController'
        ? BLOCKED_KIND[context.getHandler().name]
        : undefined;
    const req = context.switchToHttp().getRequest<Request>();
    const mail = (req.body as Record<string, unknown> | undefined)?.mail;
    // El correo se resuelve en AuditService con caché de 5 min: una ráfaga no
    // se vuelve una consulta por intento. Correo inexistente: no se registra.
    if (kind && typeof mail === 'string' && mail.trim()) {
      this.audit.recordAuth({
        kind,
        email: mail,
        reason: 'rate_limited',
        client: {
          ip: req.ip ?? null,
          userAgent: req.headers['user-agent']?.slice(0, 512) ?? null,
        },
      });
    }
    return super.throwThrottlingException(context, detail);
  }

  protected getTracker(req: Record<string, any>): Promise<string> {
    const body = req.body as Record<string, unknown> | undefined;
    const raw = body?.mail ?? body?.email;

    // Solo se toma el valor si es un string: un atacante puede mandar
    // `{"mail": {"$ne": null}}` o `{"mail": ["a","b"]}`, y si eso llega crudo
    // a la clave del contador se rompe o se convierte en clave arbitraria.
    if (typeof raw === 'string' && raw.trim() !== '') {
      // Sin normalizar, `Pepe@X.com` y `pepe@x.com` son dos contadores
      // distintos y el límite se saltea escribiendo el mail con otra
      // capitalización — es un bypass trivial, no un detalle cosmético.
      return Promise.resolve(`mail:${raw.trim().toLowerCase()}`);
    }

    // Este guard es APP_GUARD: corre en TODAS las requests, muchas sin body
    // (GET) o con el body todavía sin parsear. Prefijado para que una IP y
    // un email nunca puedan colisionar en la misma clave.
    return Promise.resolve(`ip:${req.ip}`);
  }
}
