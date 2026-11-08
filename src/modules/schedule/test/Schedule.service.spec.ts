import { Test } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ScheduleService } from '../Schedule.service';
import { PrismaService } from 'src/prisma/prisma.service';

// Helpers
const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;
const ACTOR = { uid: 'prof-1', contextRole: 'director', timezone: 'America/Bogota', semesterEndDate: null };

function buildTxMock(capturedDates: Date[]) {
  return {
    schedule: {
      create: jest.fn().mockResolvedValue({ uid: 'sched-1' }),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    classes: {
      createMany: jest
        .fn()
        .mockImplementation(({ data }: { data: { date: Date }[] }) => {
          capturedDates.push(...data.map((d) => d.date));
          return Promise.resolve({ count: data.length });
        }),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
    attendance: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

const mockConfig = { get: jest.fn() };
const mockPrisma = {
  $transaction: jest.fn(),
  schedule: { findMany: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
  groups: { findUnique: jest.fn() },
};

describe('ScheduleService - session generation', () => {
  let service: ScheduleService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(ScheduleService);
    jest.clearAllMocks();
    // Default: groupId belongs to the active tenant. Overridden by the
    // FK-guard describe block below.
    mockPrisma.groups.findUnique.mockResolvedValue({ uid: 'g-1' });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('generates sessions only on the requested day of week', async () => {
    // April 24, 2026 is Friday (5). Request Monday (1).
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-24T08:00:00'));
    mockConfig.get.mockReturnValue('2026-05-15');

    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    expect(dates.length).toBeGreaterThan(0);
    dates.forEach((date) => {
      expect(date.getUTCDay()).toBe(1);
    });
  });

  it('generates sessions with exactly 7-day intervals', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-24T08:00:00')); // Friday
    mockConfig.get.mockReturnValue('2026-05-22');

    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 5,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    expect(dates.length).toBeGreaterThan(1);
    for (let i = 1; i < dates.length; i++) {
      expect(dates[i].getTime() - dates[i - 1].getTime()).toBe(MS_PER_WEEK);
    }
  });

  it('does not generate sessions past semester end date', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-24T08:00:00')); // Friday
    const semesterEnd = new Date('2026-05-08');
    mockConfig.get.mockReturnValue('2026-05-08');

    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 5,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    dates.forEach((date) => {
      expect(date.getTime()).toBeLessThanOrEqual(semesterEnd.getTime());
    });
  });

  it('starts sessions from today when today matches the requested day', async () => {
    // April 24, 2026 is Friday (5)
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-24T08:00:00'));
    mockConfig.get.mockReturnValue('2026-04-30');

    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 5,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    const firstDate = dates[0];
    // First session must be today (April 24), not next Friday
    expect(firstDate.getUTCFullYear()).toBe(2026);
    expect(firstDate.getUTCMonth()).toBe(3); // April = 3 (0-indexed)
    expect(firstDate.getUTCDate()).toBe(24);
  });

  it('creates no sessions when semester end date is in the past', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-24T08:00:00'));
    mockConfig.get.mockReturnValue('2026-04-20'); // already past

    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 5,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    expect(dates).toHaveLength(0);
  });
});

// ─── create (FK guard — groupId must belong to the active tenant) ─────────────
//
// `groupId` is a direct FK on `Schedule`/`Classes`, not filtered by the
// tenant extension on nested reads. `groups.findUnique` IS scoped, so a
// foreign groupId resolves to null and must block the write before any
// Schedule/Classes rows are created.

describe('ScheduleService - groupId tenant guard', () => {
  let service: ScheduleService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(ScheduleService);
    jest.clearAllMocks();
  });

  it('throws NotFoundException for a groupId outside the active tenant and writes nothing', async () => {
    mockPrisma.groups.findUnique.mockResolvedValue(null); // extension scoped it out

    await expect(
      service.create({
        groupId: 'foreign-group',
        dayOfWeek: 1,
        startTime: '10:00',
        endTime: '11:00',
        institutionId: 'inst-1',
        ...ACTOR,
      }),
    ).rejects.toThrow(NotFoundException);

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

// ─── zona horaria: "hoy" lo decide la institución, no el servidor ─────────────

describe('ScheduleService - timezone', () => {
  let service: ScheduleService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();
    service = module.get(ScheduleService);
    jest.resetAllMocks();
    mockPrisma.groups.findUnique.mockResolvedValue({ profesorId: 'prof-1' });
  });

  afterEach(() => jest.useRealTimers());

  it('23:30 en Bogotá (ya es el día siguiente en UTC): la primera sesión es el día de Bogotá', async () => {
    // 2026-10-12 es lunes; en UTC ya son las 04:30 del martes 13.
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-13T04:30:00Z'));
    mockConfig.get.mockReturnValue('2026-10-20');
    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 1, // lunes
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
    });

    expect(dates[0].toISOString()).toBe('2026-10-12T00:00:00.000Z');
  });

  it('Asia/Tokyo (UTC+9) arranca el día siguiente al de UTC', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-12T20:00:00Z')); // en Tokio ya es martes 13
    mockConfig.get.mockReturnValue('2026-10-20');
    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 2, // martes
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
      timezone: 'Asia/Tokyo',
      semesterEndDate: null,
    });

    expect(dates[0].toISOString()).toBe('2026-10-13T00:00:00.000Z');
  });

  it('el fin de semestre de la institución manda sobre SEMESTER_END_DATE (AB#544)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-12T15:00:00Z')); // lunes
    mockConfig.get.mockReturnValue('2026-12-15');
    const dates: Date[] = [];
    mockPrisma.$transaction.mockImplementation(
      (fn: (tx: ReturnType<typeof buildTxMock>) => Promise<unknown>) =>
        fn(buildTxMock(dates)),
    );

    await service.create({
      groupId: 'g-1',
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      ...ACTOR,
      timezone: 'UTC',
      semesterEndDate: new Date('2026-10-26T00:00:00Z'),
    });

    expect(dates.map((d) => d.toISOString().slice(0, 10))).toEqual(['2026-10-12', '2026-10-19', '2026-10-26']);
  });
});

// ─── guard de dueño ───────────────────────────────────────────────────────────

describe('ScheduleService - owner guard', () => {
  let service: ScheduleService;
  const NOT_OWNER = {
    uid: 'other-prof',
    contextRole: 'institutional',
    timezone: 'UTC',
    semesterEndDate: null,
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();
    service = module.get(ScheduleService);
    jest.resetAllMocks();
    mockPrisma.groups.findUnique.mockResolvedValue({ profesorId: 'prof-1' });
    mockPrisma.schedule.findUnique.mockResolvedValue({ groupId: 'g-1' });
  });

  it('un institutional que no dicta el grupo recibe 403 en create, getByGroup, update y remove', async () => {
    await expect(
      service.create({
        groupId: 'g-1',
        dayOfWeek: 1,
        startTime: '10:00',
        endTime: '11:00',
        institutionId: 'inst-1',
        ...NOT_OWNER,
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.getByGroup({ groupId: 'g-1', ...NOT_OWNER }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.update({
        scheduleId: 's-1',
        data: {},
        institutionId: 'inst-1',
        ...NOT_OWNER,
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.remove({ scheduleId: 's-1', ...NOT_OWNER }),
    ).rejects.toThrow(ForbiddenException);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('el director pasa aunque no dicte el grupo', async () => {
    mockPrisma.$transaction.mockResolvedValue({ success: true });
    await expect(
      service.remove({
        scheduleId: 's-1',
        uid: 'r-1',
        contextRole: 'director',
        timezone: 'UTC',
        semesterEndDate: null,
      }),
    ).resolves.toEqual({ success: true });
  });

  it('el dueño institutional pasa', async () => {
    mockPrisma.$transaction.mockResolvedValue({ success: true });
    await expect(
      service.remove({
        scheduleId: 's-1',
        uid: 'prof-1',
        contextRole: 'institutional',
        timezone: 'UTC',
        semesterEndDate: null,
      }),
    ).resolves.toEqual({ success: true });
  });

  it('un horario inexistente o de otro tenant responde 404 y no abre transacción', async () => {
    mockPrisma.schedule.findUnique.mockResolvedValue(null);
    await expect(
      service.remove({
        scheduleId: 'x',
        uid: 'r-1',
        contextRole: 'director',
        timezone: 'UTC',
        semesterEndDate: null,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

// ─── update / remove: editar sin duplicar ni pisar historia ───────────────────

describe('ScheduleService - update/remove sin duplicar', () => {
  let service: ScheduleService;
  const BOGOTA = {
    uid: 'r-1',
    contextRole: 'director',
    timezone: 'America/Bogota',
    semesterEndDate: null,
  };

  const buildTx = (
    existing: { date: Date; rescheduledFrom: Date | null }[],
  ) => ({
    schedule: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' }),
      update: jest.fn().mockResolvedValue({
        uid: 's-1',
        groupId: 'g-1',
        dayOfWeek: 1,
        startTime: '10:00',
        endTime: '11:00',
      }),
    },
    classes: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue(existing),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  });
  type Tx = ReturnType<typeof buildTx>;

  const createdDays = (tx: Tx): string[] =>
    (tx.classes.createMany.mock.calls[0][0] as { data: { date: Date }[] }).data.map(
      (d) => d.date.toISOString().slice(0, 10),
    );

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduleService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();
    service = module.get(ScheduleService);
    jest.resetAllMocks();
    mockPrisma.groups.findUnique.mockResolvedValue({ profesorId: 'r-1' });
    mockPrisma.schedule.findUnique.mockResolvedValue({ groupId: 'g-1' });
    jest.useFakeTimers();
    // lunes 12 de octubre, 10:00 en Bogotá
    jest.setSystemTime(new Date('2026-10-12T15:00:00Z'));
    mockConfig.get.mockReturnValue('2026-11-02'); // lunes 12, 19, 26 oct y 2 nov
  });

  afterEach(() => jest.useRealTimers());

  const run = (tx: Tx) => {
    mockPrisma.$transaction.mockImplementation(
      (fn: (t: Tx) => Promise<unknown>) => fn(tx),
    );
    return service.update({
      scheduleId: 's-1',
      data: {},
      institutionId: 'inst-1',
      ...BOGOTA,
    });
  };

  it('solo borra futuras (> hoy) sin asistencia, sin cancelar y sin reprogramar', async () => {
    const tx = buildTx([]);
    await run(tx);
    expect(tx.classes.deleteMany).toHaveBeenCalledWith({
      where: {
        scheduleId: 's-1',
        isActive: true,
        date: { gt: new Date('2026-10-12T00:00:00.000Z') },
        cancelledAt: null,
        rescheduledFrom: null,
        attendance: { none: {} },
      },
    });
  });

  it('una futura con asistencia (o cancelada) que sobrevive no se vuelve a crear', async () => {
    // El 19 sobrevivió al borrado; hoy (12) existe; faltan 26 oct y 2 nov.
    const tx = buildTx([
      { date: new Date('2026-10-12T00:00:00.000Z'), rescheduledFrom: null },
      { date: new Date('2026-10-19T00:00:00.000Z'), rescheduledFrom: null },
    ]);
    await run(tx);
    expect(createdDays(tx)).toEqual(['2026-10-26', '2026-11-02']);
  });

  it('una clase reprogramada no recrea su fecha original', async () => {
    // La del 19 se movió al 21: existe con date=21 y rescheduledFrom=19.
    const tx = buildTx([
      { date: new Date('2026-10-12T00:00:00.000Z'), rescheduledFrom: null },
      {
        date: new Date('2026-10-21T00:00:00.000Z'),
        rescheduledFrom: new Date('2026-10-19T00:00:00.000Z'),
      },
    ]);
    await run(tx);
    expect(createdDays(tx)).toEqual(['2026-10-26', '2026-11-02']);
  });

  it('no crea nada si no falta ninguna fecha', async () => {
    const tx = buildTx(
      ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'].map((d) => ({
        date: new Date(`${d}T00:00:00.000Z`),
        rescheduledFrom: null,
      })),
    );
    await run(tx);
    expect(tx.classes.createMany).not.toHaveBeenCalled();
  });

  it('remove usa el mismo borrado protegido', async () => {
    const tx = buildTx([]);
    mockPrisma.$transaction.mockImplementation(
      (fn: (t: Tx) => Promise<unknown>) => fn(tx),
    );
    await service.remove({ scheduleId: 's-1', ...BOGOTA });
    expect(tx.schedule.update).toHaveBeenCalledWith({
      where: { uid: 's-1' },
      data: { isActive: false },
    });
    const where = (
      tx.classes.deleteMany.mock.calls[0][0] as { where: object }
    ).where;
    expect(where).toMatchObject({
      cancelledAt: null,
      rescheduledFrom: null,
      attendance: { none: {} },
    });
  });
});
