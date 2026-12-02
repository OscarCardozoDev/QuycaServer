/* =========================
 * ENUMS
 * ========================= */

import { EventStatus, EventType, EventPhotoType, InvitationStatus, LocationKind } from 'src/generated/prisma/client';
export { EventStatus, EventType, EventPhotoType, InvitationStatus, LocationKind };

/* =========================
 * CASOS DE USO
 * ========================= */

export interface CreateEventUseCase {
  event: {
    name: string;
    description: string;
    eventType: EventType;
    startDate: Date;
    endDate?: Date;
    locationUrl?: string | null;
    locationKind: LocationKind;
    venueId?: string | null;
    placeName?: string | null;
    address?: string | null;
    streamingUrl?: string | null;
    createdById: string;
    institutionId: string;
  };
  // Grupos propios del director (entran directo a GroupEvent, sin invitación)
  groupIds: string[];
  productIds?: string[];
  coverPhoto?: {
    base64: string;
    name: string;
    folder: string;
  };
}

export interface UpdateEventUseCase {
  eventId: string;
  data: {
    name?: string;
    description?: string;
    eventType?: EventType;
    startDate?: Date;
    endDate?: Date;
    locationUrl?: string | null;
    locationKind?: LocationKind;
    venueId?: string | null;
    placeName?: string | null;
    address?: string | null;
    streamingUrl?: string | null;
  };
}

export interface UpdateEventStatusUseCase {
  uid: string;
  status: EventStatus;
  feedback?: string;
  /** Quien revisa, del JWT: no recibe su propio aviso. */
  actorId: string;
}

export interface UpdateEventProductsUseCase {
  eventId: string;
  // IDs de las obras que pertenecen al grupo del solicitante
  productIds: string[];
  // Grupo del profesor que hace la solicitud (para reemplazar solo sus obras)
  requestingGroupId: string;
}

export interface AddEventPhotoUseCase {
  eventId: string;
  images: {
    base64: string;
    name: string;
    folder: string;
    photoType: EventPhotoType;
  }[];
}

export interface RespondEventInvitationUseCase {
  invitationId: string;
  status: Exclude<InvitationStatus, 'PENDING'>;
  /** Docente que responde, del JWT. */
  actorId: string;
}

// Rango del DTO + la institución activa (TenantGuard): sirve para descartar
// de los públicos los eventos propios. El cliente no la manda.
export interface EventCalendarQuery {
  from: string;
  to: string;
  institutionId: string;
}

/* =========================
 * PORTAFOLIO DEL ARTISTA
 * ========================= */

// Eventos en los que un autor participó (getByAuthor). "Participó" = tiene
// una obra propia expuesta — ver Event.service.ts § getByAuthor.
export interface AuthorEvent {
  uid: string;
  name: string;
  eventType: EventType;
  startDate: Date | null;
  endDate: Date | null;
  locationKind: LocationKind;
  placeName: string | null;
  address: string | null;
  locationUrl: string | null;
  worksCount: number;
  works: { uid: string; name: string }[];
}
