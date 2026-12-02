import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventService } from '../Event.service';

/** Editor único: solo quien creó el evento lo edita. El director no. */
describe('EventService — editar un evento ajeno', () => {
  let service: EventService;
  let prisma: any;
  let tx: any;
  const DOCENTE = { uid: 'doc', contextRole: 'institutional' };
  const DIRECTOR = { uid: 'dir', contextRole: 'director' };
  const EVENTO_DEL_DOCENTE = {
    uid: 'e1',
    status: 'PENDING',
    createdById: 'doc',
    institutionId: 'inst-a',
  };

  beforeEach(() => {
    tx = {
      events: {
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn(),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ uid: 'e1' }),
      },
      eventStatusChange: { create: jest.fn() },
    };
    prisma = {
      events: { findFirst: jest.fn(), update: jest.fn() },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    service = new EventService(prisma, {} as any);
  });

  it('el creador edita su evento y la búsqueda no depende del rol', async () => {
    prisma.events.findFirst.mockResolvedValue(EVENTO_DEL_DOCENTE);

    await service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DOCENTE);

    expect(prisma.events.findFirst.mock.calls[0][0].where).toEqual({ uid: 'e1' });
    expect(tx.events.update).toHaveBeenCalledTimes(1);
  });

  it('el director no es el creador: 403 en toda escritura y no se toca nada', async () => {
    prisma.events.findFirst.mockResolvedValue(EVENTO_DEL_DOCENTE);

    await expect(
      service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DIRECTOR),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(ForbiddenException);
    await expect(service.removePhoto('e1', 'ph1', DIRECTOR)).rejects.toThrow(ForbiddenException);
    await expect(service.revokeInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.removeGroupFromEvent('e1', 'g1', DIRECTOR)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.addPhoto({ eventId: 'e1', images: [] } as any, DIRECTOR),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.events.update).not.toHaveBeenCalled();
  });

  it('un evento que no existe (o es de otra institución) responde 404', async () => {
    prisma.events.findFirst.mockResolvedValue(null);

    await expect(
      service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DOCENTE),
    ).rejects.toThrow(NotFoundException);
    await expect(service.sendInvitation('e1', 'g1', DOCENTE)).rejects.toThrow(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('las obras: el creador o el docente de un grupo participante; el director no tiene excepción', async () => {
    prisma.events.findFirst.mockResolvedValue(null);
    const where = {
      uid: 'e1',
      OR: [
        { createdById: 'x' },
        { groups: { some: { groupId: 'g1', group: { profesorId: 'x' } } } },
      ],
    };

    for (const actor of [DOCENTE, DIRECTOR]) {
      prisma.events.findFirst.mockClear();
      await expect(
        service.updateEventProducts(
          { eventId: 'e1', productIds: [], requestingGroupId: 'g1' },
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
      const expected = JSON.parse(JSON.stringify(where).replace(/"x"/g, `"${actor.uid}"`));
      expect(prisma.events.findFirst.mock.calls[0][0].where).toEqual(expected);
    }
  });
});
