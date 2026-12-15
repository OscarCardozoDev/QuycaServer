import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EventService } from '../Event.service';
import { UpdateEventPhotoDto } from '../Event.dto';
import { EventPhotoType } from '../Event.interface';

/** PATCH /events/:uid/photos/:photoId: cambiar el tipo de una foto (solo el creador). */
describe('EventService — cambiar tipo de foto', () => {
  let service: EventService;
  let prisma: any;
  let tx: any;
  const CREADOR = { uid: 'doc', contextRole: 'institutional' };
  const OTRO = { uid: 'otro', contextRole: 'institutional' };
  const EVENTO = { uid: 'e1', createdById: 'doc', institutionId: 'inst-a' };
  const FOTO = { uid: 'ep1', eventId: 'e1', photoId: 'ph1', photoType: EventPhotoType.PROMO };

  beforeEach(() => {
    tx = {
      eventPhoto: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(({ data }) => ({ ...FOTO, ...data })),
      },
    };
    prisma = {
      events: { findFirst: jest.fn().mockResolvedValue(EVENTO) },
      groups: { findMany: jest.fn().mockResolvedValue([]) },
      eventPhoto: { findFirst: jest.fn().mockResolvedValue(FOTO) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    service = new EventService(prisma, {} as any);
  });

  it('el creador cambia el tipo; al pasar a HERO degrada la HERO anterior', async () => {
    const result = await service.updatePhotoType('e1', 'ph1', EventPhotoType.HERO, CREADOR);

    expect(tx.eventPhoto.updateMany).toHaveBeenCalledWith({
      where: { eventId: 'e1', photoType: EventPhotoType.HERO, NOT: { uid: 'ep1' } },
      data: { photoType: EventPhotoType.PROMO },
    });
    expect(tx.eventPhoto.update).toHaveBeenCalledWith({
      where: { uid: 'ep1' },
      data: { photoType: EventPhotoType.HERO },
    });
    expect(result.photoType).toBe(EventPhotoType.HERO);
  });

  it('pasar a MEMORY no toca las demás fotos', async () => {
    await service.updatePhotoType('e1', 'ph1', EventPhotoType.MEMORY, CREADOR);

    expect(tx.eventPhoto.updateMany).not.toHaveBeenCalled();
    expect(tx.eventPhoto.update).toHaveBeenCalledWith({
      where: { uid: 'ep1' },
      data: { photoType: EventPhotoType.MEMORY },
    });
  });

  it('otro usuario de la misma institución: 403 y no se escribe nada', async () => {
    await expect(
      service.updatePhotoType('e1', 'ph1', EventPhotoType.HERO, OTRO),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('evento de otra institución: 404 y no se escribe nada', async () => {
    prisma.events.findFirst.mockResolvedValue(null);

    await expect(
      service.updatePhotoType('e1', 'ph1', EventPhotoType.HERO, OTRO),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('foto que no pertenece a ese evento: 404', async () => {
    prisma.eventPhoto.findFirst.mockResolvedValue(null);

    await expect(
      service.updatePhotoType('e1', 'ph-ajena', EventPhotoType.HERO, CREADOR),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('tipo inválido: el DTO lo rechaza con 400 antes de llegar al servicio', async () => {
    const dto = plainToInstance(UpdateEventPhotoDto, { photoType: 'BANNER' });
    const errors = await validate(dto);

    expect(errors.map((e) => e.property)).toEqual(['photoType']);
  });
});
