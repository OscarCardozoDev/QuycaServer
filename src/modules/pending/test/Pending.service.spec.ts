/* eslint-disable @typescript-eslint/no-unsafe-assignment -- mocks de jest */
import { PendingService } from '../Pending.service';

function setup() {
  const products: any = {
    countReviewQueue: jest.fn(async () => ({ count: 2, byGroup: { g1: 2 } })),
  };
  const events: any = {
    countPendingInvitations: jest.fn(async () => 1),
    countPendingReview: jest.fn(async () => 4),
  };
  const bookings: any = { countPending: jest.fn(async () => 5) };
  const lessons: any = { countPendingReview: jest.fn(async () => 6) };
  return {
    products,
    events,
    service: new PendingService(products, events, bookings, lessons),
  };
}

describe('PendingService', () => {
  it('el docente ve su cola de obras y sus invitaciones, nada más', async () => {
    const { service, products } = setup();
    const out = await service.counts({
      uid: 'doc',
      contextRole: 'institutional',
      institutionType: 'EDUCATIONAL',
    });
    expect(Object.keys(out).sort()).toEqual(['invitations', 'review-art']);
    expect(out['review-art']).toEqual({ count: 2, byGroup: { g1: 2 } });
    expect(products.countReviewQueue).toHaveBeenCalledWith({
      uid: 'doc',
      contextRole: 'institutional',
    });
  });

  it('el estudiante no recibe ninguna clave', async () => {
    const { service, events } = setup();
    const out = await service.counts({
      uid: 'est',
      contextRole: 'student',
      institutionType: 'EDUCATIONAL',
    });
    expect(out).toEqual({});
    expect(events.countPendingReview).not.toHaveBeenCalled();
  });

  it('el director cuenta eventos por revisar', async () => {
    const { service } = setup();
    const out = await service.counts({
      uid: 'dir',
      contextRole: 'director',
      institutionType: 'EDUCATIONAL',
    });
    expect(out['review-events']).toEqual({ count: 4 });
    expect(out['review-art']).toBeUndefined();
  });
});
