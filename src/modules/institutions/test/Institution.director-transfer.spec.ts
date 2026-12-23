import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from 'src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { InstitutionService } from '../Institution.service';

// Integración contra Postgres real: el traspaso tiene que ser atómico, y eso
// solo lo prueba una transacción de verdad.
config({ path: 'env/development.env' });

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const service = new InstitutionService(prisma as never, { get: jest.fn() } as never);
const SUFFIX = Date.now().toString(36);

let institutionId: string;
const users: Record<'director' | 'sub' | 'student' | 'gone', string> = {} as never;

const roleOf = async (userId: string) =>
  (await prisma.userInstitution.findUniqueOrThrow({
    where: { userId_institutionId: { userId, institutionId } },
  })).contextRole;

const setRoles = (roles: Partial<Record<keyof typeof users, string>>) =>
  Promise.all(
    Object.entries(roles).map(([k, contextRole]) =>
      prisma.userInstitution.update({
        where: { userId_institutionId: { userId: users[k as keyof typeof users], institutionId } },
        data: { contextRole },
      }),
    ),
  );

beforeAll(async () => {
  const plan = await prisma.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'academia' } });
  const type = await prisma.userTypes.findFirstOrThrow();
  institutionId = (
    await prisma.institution.create({
      data: { name: `Traspaso ${SUFFIX}`, slug: `traspaso-${SUFFIX}`, status: 'ACTIVE', timezone: 'UTC', city: 'Tunja', subscriptionPlanId: plan.uid },
    })
  ).uid;
  for (const k of ['director', 'sub', 'student', 'gone'] as const) {
    const uid = randomUUID();
    await prisma.users.create({
      data: { uid, name: k, lastName: 'Tester', username: `tr-${k}-${SUFFIX}`, gender: 'NA', telNumber: '3000000000', userTypeId: type.uid },
    });
    await prisma.userInstitution.create({
      data: { userId: uid, institutionId, contextRole: k === 'director' ? 'director' : k === 'sub' ? 'subdirector' : 'student', isActive: k !== 'gone' },
    });
    users[k] = uid;
  }
});

afterAll(async () => {
  await prisma.userInstitution.deleteMany({ where: { institutionId } });
  await prisma.users.deleteMany({ where: { uid: { in: Object.values(users) } } });
  await prisma.institution.deleteMany({ where: { uid: institutionId } });
  await prisma.$disconnect();
  await pool.end();
});

beforeEach(() => setRoles({ director: 'director', sub: 'subdirector', student: 'student' }));

describe('InstitutionService.transferDirector', () => {
  it('el subdirector pasa a director y el director a subdirector', async () => {
    await service.transferDirector({ institutionId, directorId: users.director, userId: users.sub });
    expect(await roleOf(users.sub)).toBe('director');
    expect(await roleOf(users.director)).toBe('subdirector');
  });

  it('a quien no es subdirector responde 409 y nadie cambia', async () => {
    await expect(
      service.transferDirector({ institutionId, directorId: users.director, userId: users.student }),
    ).rejects.toThrow(ConflictException);
    expect(await roleOf(users.director)).toBe('director');
    expect(await roleOf(users.student)).toBe('student');
  });

  it('si quien traspasa ya no es director, revierte el ascenso: nunca quedan dos directores', async () => {
    await setRoles({ director: 'subdirector' });
    await expect(
      service.transferDirector({ institutionId, directorId: users.director, userId: users.sub }),
    ).rejects.toThrow(ConflictException);
    expect(await roleOf(users.sub)).toBe('subdirector');
  });
});

describe('InstitutionService.changeMemberRole', () => {
  const base = () => ({ institutionId, institutionType: 'EDUCATIONAL' as const });

  it('nombra subdirector a un estudiante y lo devuelve a su rol', async () => {
    await service.changeMemberRole({ ...base(), userId: users.student, role: 'subdirector' });
    expect(await roleOf(users.student)).toBe('subdirector');
    await service.changeMemberRole({ ...base(), userId: users.student, role: 'student' });
    expect(await roleOf(users.student)).toBe('student');
  });

  it('al director responde 409: cambia de rol solo al traspasar', async () => {
    await expect(
      service.changeMemberRole({ ...base(), userId: users.director, role: 'subdirector' }),
    ).rejects.toThrow(ConflictException);
  });

  it('un rol que el tipo de institución no admite es 400', async () => {
    await expect(
      service.changeMemberRole({ institutionId, institutionType: 'VENUE', userId: users.student, role: 'student' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('a un miembro inactivo responde 404', async () => {
    await expect(
      service.changeMemberRole({ ...base(), userId: users.gone, role: 'subdirector' }),
    ).rejects.toThrow(NotFoundException);
  });
});
