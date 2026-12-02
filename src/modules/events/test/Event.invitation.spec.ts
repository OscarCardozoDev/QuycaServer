import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventService } from '../Event.service';
import { tenantStorage } from 'src/tenant/tenant-context';

const DIRECTOR = { uid: 'dir', contextRole: 'director' };
const EVENT_A = { uid: 'e1', status: 'APPROVED', createdById: 'dir', institutionId: 'inst-a' };

describe('EventService.sendInvitation', () => {
  let service: EventService;
  let prismaMock: any;
  let storeAtUpsert: { institutionId: string | null; bypass: boolean } | undefined;
  let storeAtGroupRead: { institutionId: string | null; bypass: boolean } | undefined;

  beforeEach(() => {
    storeAtUpsert = undefined;
    storeAtGroupRead = undefined;
    prismaMock = {
      events: { findFirst: jest.fn().mockResolvedValue(EVENT_A) },
      groups: { findUnique: jest.fn() },
      groupEvent: { findFirst: jest.fn().mockResolvedValue(null) },
      eventInvitation: {
        upsert: jest.fn().mockImplementation(() => {
          storeAtUpsert = tenantStorage.getStore();
          return Promise.resolve({ uid: 'inv1' });
        }),
      },
    };
    service = new EventService(prismaMock, {} as any);
    givenGroup(null);
  });

  /** El grupo que devuelve la lectura, anotando con qué tenant se la pidió. */
  const givenGroup = (value: object | null) =>
    prismaMock.groups.findUnique.mockImplementation(() => {
      storeAtGroupRead = tenantStorage.getStore();
      return Promise.resolve(value);
    });

  const group = (over: object) => ({
    uid: 'g1',
    isActive: true,
    acceptsExternalInvites: true,
    institutionId: 'inst-a',
    ...over,
  });

  it('un grupo de otra institución con la marca apagada es 403 y no escribe nada', async () => {
    givenGroup(
      group({ institutionId: 'inst-b', acceptsExternalInvites: false }),
    );

    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(ForbiddenException);
    expect(prismaMock.eventInvitation.upsert).not.toHaveBeenCalled();
  });

  it('un grupo de la misma institución con la marca apagada sí se invita: la marca es solo hacia afuera', async () => {
    givenGroup(group({ acceptsExternalInvites: false }));

    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).resolves.toEqual({ uid: 'inv1' });
  });

  it('rechaza si el grupo no existe o está desactivado', async () => {
    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(NotFoundException);
    givenGroup(group({ isActive: false }));
    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(NotFoundException);
  });

  it('un grupo ya vinculado no se invita', async () => {
    givenGroup(group({}));
    prismaMock.groupEvent.findFirst.mockResolvedValue({ uid: 'ge' });

    await expect(service.sendInvitation('e1', 'g1', DIRECTOR)).rejects.toThrow(BadRequestException);
  });

  it('un grupo de otra institución: lee sin filtro y escribe la invitación en el tenant del GRUPO', async () => {
    givenGroup(group({ institutionId: 'inst-b' }));

    await service.sendInvitation('e1', 'g1', DIRECTOR);

    // La lectura del grupo es el único bypass; la escritura presta el tenant del grupo.
    expect(storeAtGroupRead?.bypass).toBe(true);
    expect(storeAtUpsert).toEqual({ institutionId: 'inst-b', bypass: false });
    const args = prismaMock.eventInvitation.upsert.mock.calls[0][0];
    expect(args.create).toEqual({ eventId: 'e1', groupId: 'g1', institutionId: 'inst-b' });
    // Reinvitar reabre la invitación y limpia el recordatorio.
    expect(args.update).toMatchObject({ status: 'PENDING', respondedAt: null, remindedAt: null });
  });
});
