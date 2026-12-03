import type { VenuePhotoKind } from 'src/generated/prisma/client';
import type { CreateVenueDto, UpdateVenueDto } from './Venue.dto';

/** El DTO más lo que pone el guard: la institución activa. */
export interface CreateVenueUseCase {
  institutionId: string;
  data: CreateVenueDto;
}

export interface UpdateVenueUseCase {
  venueId: string;
  data: UpdateVenueDto;
}

/** Fechas ya convertidas de hora de pared a UTC; `createdById` sale de la sesión. */
export interface CreateVenueBlockUseCase {
  institutionId: string;
  venueId: string;
  createdById: string;
  startsAt: Date;
  endsAt: Date;
  reason?: string;
}

/** La carpeta no se recibe: el servicio fija `'venues'`. */
export interface AddVenuePhotoUseCase {
  venueId: string;
  base64: string;
  name: string;
  kind: VenuePhotoKind;
}
