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
    // En un borrador, descripción, fecha y lugar pueden faltar.
    description?: string;
    eventType: EventType;
    startDate?: Date;
    endDate?: Date;
    locationUrl?: string | null;
    locationKind?: LocationKind;
    venueId?: string | null;
    placeName?: string | null;
    address?: string | null;
    streamingUrl?: string | null;
    createdById: string;
    institutionId: string;
  };
  /** Nace DRAFT (privado, sin revisión) en vez de PENDING. */
  draft?: boolean;
  // Grupos que participan, de cualquier institución. Los que el creador tiene a cargo
  // entran directo (GroupEvent); los demás, por EventInvitation en el tenant del grupo.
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
  /** Al aceptar: obras del grupo que entran al evento. */
  productIds?: string[];
}

/** Búsqueda de grupos para invitar: el DTO más la institución activa (guard). */
export interface SearchGroupsUseCase {
  scope: 'own' | 'others';
  q?: string;
  city?: string;
  institutionId?: string;
  page?: number;
  /** La institución activa, de TenantGuard. */
  activeInstitutionId: string;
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

/* =========================
 * MIS EVENTOS
 * ========================= */

/** `uid` es del JWT; el resto, del DTO. */
export interface MineEventsQuery {
  uid: string;
  status?: EventStatus;
  page: number;
  pageSize: number;
}

/* =========================
 * ESPACIOS (E5)
 * ========================= */

import type { PrismaService } from 'src/prisma/prisma.service';

/** Cliente de una transacción interactiva del cliente extendido. */
export type Tx = Omit<PrismaService, '$connect' | '$disconnect' | '$transaction' | '$extends'>;

/** La solicitud al espacio que una decisión del gestor (o el vencimiento) resuelve. */
export interface VenueBookingRef {
  uid: string;
  /** Tenant del espacio, dueño de la fila. */
  institutionId: string;
  eventId: string | null;
}

export type VenueDecision = 'ACCEPT' | 'REJECT' | 'EXPIRE' | 'CANCEL';
