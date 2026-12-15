import { VenueService } from '../Venue.service';

describe('VenueService.setup — ficha pendiente al iniciar sesión', () => {
  const build = (published: number) => {
    const count = jest.fn().mockResolvedValue(published);
    const service = new VenueService({ venue: { count } } as never, {} as never);
    return { service, count };
  };

  it('un Establecimiento sin espacios publicados queda pendiente', async () => {
    const { service, count } = build(0);
    await expect(service.setup('VENUE')).resolves.toEqual({ pending: true });
    expect(count).toHaveBeenCalledWith({ where: { isActive: true, isPublished: true } });
  });

  it('con un espacio publicado ya no', async () => {
    await expect(build(1).service.setup('VENUE')).resolves.toEqual({ pending: false });
  });

  it.each(['EDUCATIONAL', 'INDEPENDENT'] as const)('%s nunca queda pendiente ni consulta', async (type) => {
    const { service, count } = build(0);
    await expect(service.setup(type)).resolves.toEqual({ pending: false });
    expect(count).not.toHaveBeenCalled();
  });
});
