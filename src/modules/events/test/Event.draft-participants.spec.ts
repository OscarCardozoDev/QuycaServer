import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventService } from '../Event.service';

/** Un borrador guardado cambia sus grupos y obras: antes el asistente los bloqueaba. */
describe('EventService — grupos y obras de un borrador', () => {
  let service: EventService;
  let prisma: any;
  let tx: any;
  const DOCENTE = { uid: 'doc', contextRole: 'institutional' };
  const BORRADOR = {
    uid: 'e1',
    status: 'DRAFT',
    createdById: 'doc',
    institutionId: 'inst-a',
  };

  beforeEach(() => {
    tx = {
      groupEvent: { deleteMany: jest.fn(), createMany: jest.fn() },
      eventProduct: { deleteMany: jest.fn(), createMany: jest.fn() },
      eventInvitation: { deleteMany: jest.fn(), create: jest.fn() },
    };
    prisma = {
      events: { findFirst: jest.fn().mockResolvedValue(BORRADOR) },
      groups: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ uid: 'g1' }, { uid: 'g2' }]) // a cargo del docente
          .mockResolvedValueOnce([{ uid: 'g9', institutionId: 'inst-b' }]), // invitado
      },
      products: { count: jest.fn().mockResolvedValue(2) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    service = new EventService(prisma, {} as any);
  });

  it('reemplaza grupos, invitaciones y obras', async () => {
    await service.setDraftParticipants(
      'e1',
      ['g1', 'g2', 'g9'],
      ['p1', 'p2'],
      DOCENTE,
    );

    expect(tx.groupEvent.deleteMany).toHaveBeenCalledWith({
      where: { eventId: 'e1' },
    });
    expect(tx.eventInvitation.deleteMany).toHaveBeenCalledWith({
      where: { eventId: 'e1' },
    });
    expect(tx.groupEvent.createMany).toHaveBeenCalledWith({
      data: [
        { groupId: 'g1', eventId: 'e1' },
        { groupId: 'g2', eventId: 'e1' },
      ],
    });
    expect(tx.eventProduct.createMany).toHaveBeenCalledWith({
      data: [
        { productId: 'p1', eventId: 'e1' },
        { productId: 'p2', eventId: 'e1' },
      ],
    });
    expect(tx.eventInvitation.create).toHaveBeenCalledWith({
      data: { eventId: 'e1', groupId: 'g9', institutionId: 'inst-b' },
    });
  });

  it('una obra que no es de un grupo a cargo: 400 y no se toca nada', async () => {
    prisma.products.count.mockResolvedValue(1);
    await expect(
      service.setDraftParticipants(
        'e1',
        ['g1', 'g2', 'g9'],
        ['p1', 'ajena'],
        DOCENTE,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('un evento ya enviado no pasa por aquí', async () => {
    prisma.events.findFirst.mockResolvedValue({
      ...BORRADOR,
      status: 'PENDING',
    });
    await expect(
      service.setDraftParticipants('e1', [], [], DOCENTE),
    ).rejects.toThrow(ConflictException);
  });
});
