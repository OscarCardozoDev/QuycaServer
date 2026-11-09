import { NotFoundException } from '@nestjs/common';
import { EventService } from '../Event.service';

/** AB#546: solo el creador o el director editan un evento. Afuera, 404. */
describe('EventService — editar un evento ajeno', () => {
  let service: EventService;
  let prisma: any;
  const DOCENTE = { uid: 'doc', contextRole: 'institutional' };
  const DIRECTOR = { uid: 'dir', contextRole: 'director' };

  beforeEach(() => {
    prisma = {
      events: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
    };
    service = new EventService(prisma, {} as any);
  });

  it('el docente solo encuentra los eventos que creó', async () => {
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', status: 'PENDING' });

    await service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DOCENTE);
    expect(prisma.events.findFirst.mock.calls[0][0].where).toEqual({
      uid: 'e1',
      createdById: 'doc',
    });
  });

  it('el evento de otro docente responde 404 y no se toca', async () => {
    prisma.events.findFirst.mockResolvedValue(null);

    await expect(
      service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DOCENTE),
    ).rejects.toThrow(NotFoundException);
    await expect(service.sendInvitation('e1', 'g1', DOCENTE)).rejects.toThrow(NotFoundException);
    await expect(service.removePhoto('e1', 'ph1', DOCENTE)).rejects.toThrow(NotFoundException);
    await expect(service.revokeInvitation('e1', 'g1', DOCENTE)).rejects.toThrow(NotFoundException);
    await expect(service.removeGroupFromEvent('e1', 'g1', DOCENTE)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.addPhoto({ eventId: 'e1', images: [] } as any, DOCENTE),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.events.update).not.toHaveBeenCalled();
  });

  it('el director edita cualquier evento de su institución', async () => {
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', status: 'PENDING' });

    await service.updateEventUseCase({ eventId: 'e1', data: { name: 'x' } }, DIRECTOR);
    expect(prisma.events.findFirst.mock.calls[0][0].where).toEqual({ uid: 'e1' });
  });

  it('las obras: además del creador, el docente a cargo de un grupo participante', async () => {
    prisma.events.findFirst.mockResolvedValue(null);

    await expect(
      service.updateEventProducts(
        { eventId: 'e1', productIds: [], requestingGroupId: 'g1' },
        DOCENTE,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.events.findFirst.mock.calls[0][0].where).toEqual({
      uid: 'e1',
      OR: [
        { createdById: 'doc' },
        { groups: { some: { groupId: 'g1', group: { profesorId: 'doc' } } } },
      ],
    });
  });
});
