import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventService } from '../Event.service';
import { MineEventsDto } from '../Event.dto';
import { EventStatus } from '../Event.interface';

const ME = { uid: 'doc', contextRole: 'institutional' };

const row = (uid: string, over: Record<string, unknown> = {}) => ({
  uid,
  name: uid,
  eventType: 'EXHIBITION',
  status: 'APPROVED',
  startDate: new Date('2027-03-01T18:00:00Z'),
  endDate: null,
  locationKind: 'EXTERNAL',
  placeName: 'Parque',
  address: null,
  createdById: 'doc',
  institution: { name: 'Org', timezone: 'America/Bogota' },
  groups: [],
  photos: [],
  ...over,
});

describe('MineEventsDto: pageSize', () => {
  const check = async (query: object) =>
    validate(plainToInstance(MineEventsDto, query));

  it.each([8, 16, 32])('acepta %i', async (n) => {
    expect(await check({ pageSize: String(n) })).toHaveLength(0);
  });

  it.each(['100', '7', '0', 'abc'])('rechaza %s', async (n) => {
    expect(await check({ pageSize: n })).not.toHaveLength(0);
  });

  it('sin pageSize toma 8; page debe ser >= 1', async () => {
    expect(plainToInstance(MineEventsDto, {}).pageSize).toBe(8);
    expect(await check({ page: '0' })).not.toHaveLength(0);
  });
});

describe('EventService.getMine', () => {
  let prisma: any;
  let service: EventService;

  const setup = (created: object[], joined: object[], groups = [{ uid: 'g1' }]) => {
    prisma = {
      groups: { findMany: jest.fn().mockResolvedValue(groups) },
      events: {
        findMany: jest
          .fn()
          // 1.ª llamada: creados (extensión); 2.ª: participante (runWithoutTenant)
          .mockResolvedValueOnce(created)
          .mockResolvedValueOnce(joined),
      },
    };
    service = new EventService(prisma, {} as any);
  };

  it('23 eventos: 8 en la página 1, 7 en la 3, total 23 y counts con ceros', async () => {
    const created = Array.from({ length: 23 }, (_, i) =>
      row(`e${i}`, {
        startDate: new Date(Date.UTC(2027, 0, 1 + i)),
        status: i < 20 ? 'APPROVED' : 'DRAFT',
      }),
    );
    setup(created, []);
    const p1 = await service.getMine({ uid: 'doc', page: 1, pageSize: 8 });
    expect(p1.items).toHaveLength(8);
    expect(p1.total).toBe(23);
    expect(p1.counts).toEqual({
      DRAFT: 3, PENDING: 0, AWAITING_VENUE: 0, APPROVED: 20, REJECTED: 0, CANCELLED: 0, COMPLETED: 0,
    });

    setup(created, []);
    const p3 = await service.getMine({ uid: 'doc', page: 3, pageSize: 8 });
    expect(p3.items).toHaveLength(7);
  });

  it('orden: sin fecha primero, luego la más lejana', async () => {
    setup(
      [
        row('viejo', { startDate: new Date('2027-01-01T00:00:00Z') }),
        row('borrador', { startDate: null, status: 'DRAFT' }),
        row('nuevo', { startDate: new Date('2027-06-01T00:00:00Z') }),
      ],
      [],
    );
    const { items } = await service.getMine({ uid: 'doc', page: 1, pageSize: 8 });
    expect(items.map((i) => i.uid)).toEqual(['borrador', 'nuevo', 'viejo']);
  });

  it('el filtro por estado acota items y total pero no counts', async () => {
    setup([row('a'), row('b', { status: 'PENDING' })], []);
    const r = await service.getMine({ uid: 'doc', status: EventStatus.PENDING, page: 1, pageSize: 8 });
    expect(r.total).toBe(1);
    expect(r.counts.APPROVED).toBe(1);
    expect(r.counts.PENDING).toBe(1);
  });

  it('participante: sin createdById, con el nombre de sus grupos; la consulta es explícita por grupo y excluye DRAFT', async () => {
    const other = row('x', {
      createdById: 'otro',
      groups: [
        { group: { uid: 'g1', name: 'Mi grupo' } },
        { group: { uid: 'g9', name: 'Ajeno' } },
      ],
    });
    setup([], [other]);
    const { items } = await service.getMine({ uid: 'doc', page: 1, pageSize: 8 });
    expect(items[0]).toMatchObject({ role: 'participant', participatingGroups: ['Mi grupo'] });
    expect(items[0]).not.toHaveProperty('createdById');
    const where = prisma.events.findMany.mock.calls[1][0].where;
    expect(where.groups.some.groupId.in).toEqual(['g1']);
    expect(where.status).toEqual({ not: 'DRAFT' });
  });

  it('en los dos conjuntos gana organizer, y trae createdById', async () => {
    setup([row('e1')], [row('e1')]);
    const { items, total } = await service.getMine({ uid: 'doc', page: 1, pageSize: 8 });
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({ role: 'organizer', createdById: 'doc' });
  });

  it('sin grupos a cargo no consulta otras instituciones', async () => {
    setup([row('e1')], [], []);
    await service.getMine({ uid: 'doc', page: 1, pageSize: 8 });
    expect(prisma.events.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('EventService.getCalendar: participación', () => {
  const range = { from: '2027-03-01T00:00:00Z', to: '2027-03-07T00:00:00Z', institutionId: 'mi-inst' };
  const pub = (uid: string, institutionId = 'otra') => ({
    uid, name: uid, institutionId, eventType: 'EXHIBITION', startDate: new Date('2027-03-02T00:00:00Z'),
    endDate: null, locationKind: 'EXTERNAL', placeName: null, address: null, locationUrl: null,
    institution: { name: 'Otra', timezone: 'America/Bogota' },
  });

  it('public trae participatingGroups (vacío si no participa) y pide COMPLETED solo de los aceptados', async () => {
    const prisma: any = {
      events: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([pub('e1'), pub('e2'), pub('propio', 'mi-inst')]),
      },
      eventInvitation: {
        findMany: jest.fn().mockResolvedValue([{ eventId: 'e1', group: { name: 'B Coro' } }]),
      },
    };
    const res = await new EventService(prisma, {} as any).getCalendar(range);

    expect(res.public.map((e) => [e.uid, e.participatingGroups])).toEqual([
      ['e1', ['B Coro']],
      ['e2', []],
    ]);
    expect(res.public[0]).not.toHaveProperty('institutionId');
    expect(prisma.eventInvitation.findMany.mock.calls[0][0].where).toEqual({ status: 'ACCEPTED' });
    const or = prisma.events.findMany.mock.calls[1][0].where.OR;
    expect(or).toEqual([
      { status: 'APPROVED' },
      { status: 'COMPLETED', uid: { in: ['e1'] } },
    ]);
    // AWAITING_VENUE nunca entra en la consulta
    expect(JSON.stringify(or)).not.toContain('AWAITING_VENUE');
  });
});

describe('EventService.getIcs / getPreview / getHistory', () => {
  const ev = {
    uid: 'e1', name: 'Expo', description: 'd', startDate: new Date('2027-03-01T23:00:00Z'),
    endDate: null, placeName: 'Parque', address: 'Calle 20', locationUrl: null, createdById: 'doc',
  };

  it('pública: filtra por APPROVED/COMPLETED y 404 si no hay', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const svc = new EventService({ events: { findFirst } } as any, {} as any);
    await expect(svc.getIcs('e1')).rejects.toThrow(NotFoundException);
    expect(findFirst.mock.calls[0][0].where).toEqual({
      uid: 'e1', isActive: true, status: { in: ['APPROVED', 'COMPLETED'] },
    });
  });

  it('pública: DTSTART de Tunja en UTC y nombre de archivo', async () => {
    const svc = new EventService({ events: { findFirst: jest.fn().mockResolvedValue(ev) } } as any, {} as any);
    const { fileName, body } = await svc.getIcs('e1');
    expect(fileName).toBe('expo.ics');
    expect(body).toContain('DTSTART:20270301T230000Z');
    expect(body).toContain('LOCATION:Parque\\, Calle 20');
  });

  it('manage: el creador baja el archivo', async () => {
    const svc = new EventService({ events: { findFirst: jest.fn().mockResolvedValue(ev) } } as any, {} as any);
    await expect(svc.getIcs('e1', ME)).resolves.toHaveProperty('fileName', 'expo.ics');
  });

  it('manage: otro docente que no participa recibe 403 (evento de la institución) o 404 (ajeno)', async () => {
    const prisma = (found: object | null) => ({
      events: { findFirst: jest.fn().mockResolvedValue(found) },
      groups: { findMany: jest.fn().mockResolvedValue([{ uid: 'g1' }]) },
      groupEvent: { findFirst: jest.fn().mockResolvedValue(null) },
    });
    const otro = { uid: 'otro', contextRole: 'institutional' };
    await expect(new EventService(prisma(ev) as any, {} as any).getIcs('e1', otro)).rejects.toThrow(ForbiddenException);
    await expect(new EventService(prisma(null) as any, {} as any).getIcs('e1', otro)).rejects.toThrow(NotFoundException);
  });

  it('manage: el docente de un grupo participante de otra institución lo baja', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(ev);
    const svc = new EventService(
      {
        events: { findFirst },
        groups: { findMany: jest.fn().mockResolvedValue([{ uid: 'g1' }]) },
        groupEvent: { findFirst: jest.fn().mockResolvedValue({ eventId: 'e1' }) },
      } as any,
      {} as any,
    );
    await expect(svc.getIcs('e1', { uid: 'otro', contextRole: 'institutional' })).resolves.toHaveProperty('fileName');
  });

  it('un evento sin fecha no tiene .ics: 400', async () => {
    const svc = new EventService({ events: { findFirst: jest.fn().mockResolvedValue({ ...ev, startDate: null }) } } as any, {} as any);
    await expect(svc.getIcs('e1', ME)).rejects.toThrow(BadRequestException);
  });

  it('vista previa: otro usuario 403, otra institución 404', async () => {
    const mk = (found: object | null) => new EventService({ events: { findFirst: jest.fn().mockResolvedValue(found) } } as any, {} as any);
    await expect(mk({ createdById: 'doc' }).getPreview('e1', ME)).resolves.toBeDefined();
    await expect(mk({ createdById: 'x' }).getPreview('e1', ME)).rejects.toThrow(ForbiddenException);
    await expect(mk(null).getPreview('e1', ME)).rejects.toThrow(NotFoundException);
  });

  it('historial: 404 si el evento no es de la institución activa; arma "by" con el usuario', async () => {
    const miss = new EventService({ events: { findFirst: jest.fn().mockResolvedValue(null) } } as any, {} as any);
    await expect(miss.getHistory('e1')).rejects.toThrow(NotFoundException);

    const svc = new EventService(
      {
        events: { findFirst: jest.fn().mockResolvedValue({ uid: 'e1' }) },
        eventStatusChange: {
          findMany: jest.fn().mockResolvedValue([
            { from: null, to: 'PENDING', reason: 'created', note: null, createdAt: new Date(0), byUserId: 'u1' },
            { from: 'PENDING', to: 'COMPLETED', reason: 'date.passed', note: null, createdAt: new Date(1), byUserId: null },
          ]),
        },
        users: { findMany: jest.fn().mockResolvedValue([{ uid: 'u1', name: 'Ana', lastName: 'Ruiz' }]) },
      } as any,
      {} as any,
    );
    const h = await svc.getHistory('e1');
    expect(h[0].by).toEqual({ name: 'Ana', lastName: 'Ruiz' });
    expect(h[1].by).toBeNull();
  });
});
