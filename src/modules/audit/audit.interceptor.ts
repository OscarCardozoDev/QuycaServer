import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { Observable } from 'rxjs';
import type { Response } from 'express';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { SKIP_AUDIT_KEY } from 'src/decorators/skip-audit.decorator';
import { auditStorage } from 'src/decorators/audit-target';
import { AuditService } from './Audit.service';
import type {
  AuditCategory,
  AuditEvent,
  AuditMethod,
  AuditTarget,
} from './audit.types';

const CATEGORY: Record<string, AuditCategory> = {
  POST: 'create',
  PUT: 'update',
  PATCH: 'update',
  DELETE: 'delete',
};

/**
 * Registra toda escritura exitosa (2xx y 3xx). Escribe en `res.finish`, cuando
 * la respuesta ya salió: el request no espera al registro. Ignora lecturas,
 * rutas con `@SkipAudit()` y respuestas ≥ 400.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();
    const category = CATEGORY[req.method];
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_AUDIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!category || skip) return next.handle();

    const operation = this.reflector.get<{ summary?: string } | undefined>(
      DECORATORS.API_OPERATION,
      context.getHandler(),
    );
    const store: { target?: AuditTarget } = {};

    res.once('finish', () => {
      if (res.statusCode >= 400) return;
      this.audit.record(
        buildEvent(
          req,
          res.statusCode,
          category,
          operation?.summary,
          store.target,
        ),
      );
    });

    // El controlador corre dentro del contexto: `setAuditTarget()` desde el servicio llega acá.
    return new Observable((subscriber) =>
      auditStorage.run(store, () => next.handle().subscribe(subscriber)),
    );
  }
}

export function buildEvent(
  req: AuthenticatedRequest,
  statusCode: number,
  category: AuditCategory,
  summary: string | undefined,
  target: AuditTarget | undefined,
): Omit<AuditEvent, '_id' | 'schemaVersion'> {
  const route = (req.route as { path?: string } | undefined)?.path ?? req.path;
  const params = (req.params ?? {}) as Record<string, string | undefined>;
  const role = req.contextRole ?? req.platformRole ?? null;
  return {
    occurredAt: new Date(),
    institution: {
      id: req.institution?.uid ?? null,
      name: req.institution?.name ?? null,
    },
    actor: {
      userId: req.user?.uid ?? null,
      name: req.auditActorName ?? null,
      role,
      roleScope: req.contextRole
        ? 'institution'
        : req.platformRole
          ? 'platform'
          : null,
    },
    action: {
      category,
      summary: summary ?? `${req.method} ${route}`,
      method: req.method as AuditMethod,
      route,
    },
    target: target ?? {
      type: null,
      id: params.id ?? params.uid ?? null,
      label: null,
    },
    outcome: { statusCode },
    client: {
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent']?.slice(0, 512) ?? null,
    },
  };
}
