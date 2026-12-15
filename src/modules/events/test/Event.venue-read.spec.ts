import { EventService } from '../Event.service';

const VENUE = {
  uid: 'v1',
  name: 'Sala',
  slug: 'sala',
  city: 'Bogota',
  address: 'Cra 1',
  latitude: 4.6,
  longitude: -74.07,
  institution: { name: 'Org', slug: 'org' },
};
const ev = (uid: string, venueId: string | null, over: object = {}) => ({
  uid,
  name: uid,
  eventType: 'EXHIBITION',
  status: 'APPROVED',
  startDate: new Date('2027-03-01T18:00:00Z'),
  endDate: null,
  createdById: 'doc',
  venueId,
  institution: { name: 'Org', timezone: 'America/Bogota' },
  groups: [],
  photos: [],
  ...over,
});

describe('EventService: venue en las lecturas', () => {
  let prisma: any;
  let service: EventService;
  beforeEach(() => {
    prisma = {
      groups: { findMany: jest.fn().mockResolvedValue([{ uid: 'g1' }]) },
      events: { findMany: jest.fn() },
      venue: { findMany: jest.fn().mockResolvedValue([VENUE]) },
    };
    service = new EventService(prisma, {} as any);
  });

  it('getAll: con venueId trae venue, sin venueId null, una sola consulta', async () => {
    prisma.events.findMany.mockResolvedValue([ev('a', 'v1'), ev('b', 'v1'), ev('c', null)]);
    const out: any[] = await service.getAll({});
    expect(out[0].venue).toEqual({
      uid: 'v1', name: 'Sala', slug: 'sala', city: 'Bogota', address: 'Cra 1', latitude: 4.6, longitude: -74.07,
      institutionName: 'Org', institutionSlug: 'org',
    });
    expect(out[1].venue.uid).toBe('v1');
    expect(out[2].venue).toBeNull();
    expect(prisma.venue.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.venue.findMany.mock.calls[0][0].where).toEqual({ uid: { in: ['v1'] } });
  });

  it('sin ningun venueId no consulta venue', async () => {
    prisma.events.findMany.mockResolvedValue([ev('c', null)]);
    await service.getAll({});
    expect(prisma.venue.findMany).not.toHaveBeenCalled();
  });

  it('getMine: venue y myGroupIds', async () => {
    const g = (uid: string) => ({ group: { uid, name: uid } });
    prisma.events.findMany
      .mockResolvedValueOnce([ev('own', null)])
      .mockResolvedValueOnce([ev('joined', 'v1', { createdById: 'x', groups: [g('g1'), g('g9')] })]);
    const out = await service.getMine({ uid: 'doc', page: 1, pageSize: 8 } as any);
    const joined: any = out.items.find((i) => i.uid === 'joined');
    const own: any = out.items.find((i) => i.uid === 'own');
    expect(joined.myGroupIds).toEqual(['g1']);
    expect(joined.venue.institutionSlug).toBe('org');
    expect(own.myGroupIds).toEqual([]);
    expect(own.venue).toBeNull();
    expect(prisma.venue.findMany).toHaveBeenCalledTimes(1);
  });

  it('getById manage: trae venue', async () => {
    prisma.events.findFirst = jest.fn().mockResolvedValue(ev('a', 'v1', { institutionId: 'i' }));
    const out: any = await service.getById('a', 'manage', 'doc');
    expect(out.venue.uid).toBe('v1');
  });
});
