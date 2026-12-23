import 'reflect-metadata';
import { EventEmitter } from 'events';
import { lastValueFrom, of, defer } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { ApiOperation } from '@nestjs/swagger';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { SkipAudit } from 'src/decorators/skip-audit.decorator';
import { setAuditTarget } from 'src/decorators/audit-target';
import { AuditInterceptor } from '../audit.interceptor';
import type { AuditService } from '../Audit.service';

class GroupsController {
  @ApiOperation({ summary: 'Crear grupo' })
  create() {}

  @SkipAudit()
  @ApiOperation({ summary: 'Marcar como leída' })
  read() {}

  noSummary() {}
}

function run(opts: {
  method: string;
  handler: keyof GroupsController;
  status: number;
  req?: Record<string, unknown>;
  body?: () => unknown;
}) {
  const audit = { record: jest.fn() };
  const interceptor = new AuditInterceptor(
    new Reflector(),
    audit as unknown as AuditService,
  );
  const res = Object.assign(new EventEmitter(), { statusCode: opts.status });
  const req = {
    method: opts.method,
    route: { path: '/groups/:id' },
    path: '/groups/abc',
    params: { id: 'abc' },
    ip: '10.0.0.9',
    headers: { 'user-agent': 'x'.repeat(600) },
    user: { uid: 'u1' },
    auditActorName: 'Ana Ríos',
    contextRole: 'director',
    institution: { uid: 'i1', name: 'Uno' },
    ...opts.req,
  };
  const context = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getHandler: () => GroupsController.prototype[opts.handler],
    getClass: () => GroupsController,
  } as unknown as ExecutionContext;
  const next: CallHandler = {
    handle: () => defer(() => of(opts.body ? opts.body() : 'ok')),
  };
  return {
    audit,
    done: async () => {
      await lastValueFrom(interceptor.intercept(context, next));
      res.emit('finish');
    },
  };
}

describe('AuditInterceptor', () => {
  it('POST 201 registra los campos de § 5.1', async () => {
    const { audit, done } = run({
      method: 'POST',
      handler: 'create',
      status: 201,
    });
    await done();
    expect(audit.record).toHaveBeenCalledTimes(1);
    const event = audit.record.mock.calls[0][0] as {
      client: { userAgent: string };
      occurredAt: Date;
    };
    expect(event).toMatchObject({
      institution: { id: 'i1', name: 'Uno' },
      actor: {
        userId: 'u1',
        name: 'Ana Ríos',
        role: 'director',
        roleScope: 'institution',
      },
      action: {
        category: 'create',
        summary: 'Crear grupo',
        method: 'POST',
        route: '/groups/:id',
      },
      target: { type: null, id: 'abc', label: null },
      outcome: { statusCode: 201 },
      client: { ip: '10.0.0.9' },
    });
    expect(event.client.userAgent).toHaveLength(512);
    expect(event.occurredAt).toBeInstanceOf(Date);
  });

  it('GET no registra', async () => {
    const { audit, done } = run({
      method: 'GET',
      handler: 'create',
      status: 200,
    });
    await done();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([400, 403, 404, 409, 500])(
    'respuesta %i no registra',
    async (status) => {
      const { audit, done } = run({
        method: 'DELETE',
        handler: 'create',
        status,
      });
      await done();
      expect(audit.record).not.toHaveBeenCalled();
    },
  );

  it('@SkipAudit() no registra', async () => {
    const { audit, done } = run({
      method: 'PATCH',
      handler: 'read',
      status: 200,
    });
    await done();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('setAuditTarget() desde el servicio llega al registro', async () => {
    const { audit, done } = run({
      method: 'DELETE',
      handler: 'create',
      status: 200,
      body: () =>
        setAuditTarget({ type: 'group', id: 'g1', label: 'Taller de óleo' }),
    });
    await done();
    expect(audit.record.mock.calls[0][0].target).toEqual({
      type: 'group',
      id: 'g1',
      label: 'Taller de óleo',
    });
    expect(audit.record.mock.calls[0][0].action.category).toBe('delete');
  });

  it('ruta pública: actor vacío; rol de plataforma con su alcance', async () => {
    const pub = run({
      method: 'POST',
      handler: 'create',
      status: 201,
      req: {
        user: undefined,
        auditActorName: undefined,
        contextRole: undefined,
        institution: undefined,
      },
    });
    await pub.done();
    expect(pub.audit.record.mock.calls[0][0].actor).toEqual({
      userId: null,
      name: null,
      role: null,
      roleScope: null,
    });

    const platform = run({
      method: 'PUT',
      handler: 'create',
      status: 200,
      req: { contextRole: undefined, platformRole: 'quyca_admin' },
    });
    await platform.done();
    expect(platform.audit.record.mock.calls[0][0].actor).toMatchObject({
      role: 'quyca_admin',
      roleScope: 'platform',
    });
  });

  it('sin resumen: la acción cae a "MÉTODO ruta"', async () => {
    const { audit, done } = run({
      method: 'POST',
      handler: 'noSummary',
      status: 201,
    });
    await done();
    expect(audit.record.mock.calls[0][0].action.summary).toBe(
      'POST /groups/:id',
    );
  });
});
