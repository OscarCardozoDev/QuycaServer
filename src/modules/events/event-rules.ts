import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventStatus, LocationKind } from 'src/generated/prisma/client';

/**
 * Quién mueve el estado. `review` = quien tiene events.review; `venue` = el
 * gestor del espacio (E5); `system` = vencimiento y fecha pasada.
 */
export type StatusActor = 'organizer' | 'review' | 'venue' | 'system';

const S = EventStatus;

/** Mapa de transiciones (plan hijo § 5.2). Fuera del mapa: 409. */
export const EVENT_TRANSITIONS: Record<
  EventStatus,
  Partial<Record<EventStatus, readonly StatusActor[]>>
> = {
  [S.DRAFT]: { [S.PENDING]: ['organizer'] },
  [S.PENDING]: {
    [S.APPROVED]: ['review'],
    [S.AWAITING_VENUE]: ['review'],
    [S.REJECTED]: ['review'],
    [S.CANCELLED]: ['review', 'organizer'],
  },
  [S.AWAITING_VENUE]: {
    [S.APPROVED]: ['venue'],
    [S.PENDING]: ['venue', 'organizer', 'system'],
    [S.CANCELLED]: ['review', 'organizer'],
  },
  [S.APPROVED]: {
    [S.PENDING]: ['organizer'],
    [S.CANCELLED]: ['review', 'organizer'],
    [S.COMPLETED]: ['system'],
  },
  [S.REJECTED]: { [S.PENDING]: ['organizer'] },
  [S.CANCELLED]: {},
  [S.COMPLETED]: {},
};

export function canTransition(
  from: EventStatus,
  to: EventStatus,
  actor: StatusActor,
): boolean {
  return EVENT_TRANSITIONS[from][to]?.includes(actor) ?? false;
}

export function assertTransition(
  from: EventStatus,
  to: EventStatus,
  actor: StatusActor,
): void {
  if (!canTransition(from, to, actor)) {
    throw new ConflictException(`Transition ${from} -> ${to} is not allowed`);
  }
}

/** Fecha, hora y lugar: cambiarlos devuelve el evento a revisión (plan hijo, fila 7). */
export const SUBSTANTIVE_FIELDS = [
  'startDate',
  'endDate',
  'locationKind',
  'venueId',
  'placeName',
  'address',
  'locationUrl',
  'streamingUrl',
] as const;

type Value = Date | string | null | undefined;
const norm = (v: Value) => (v instanceof Date ? v.getTime() : (v ?? null));

/** `patch` trae solo lo que se manda; `undefined` = no cambia. El formulario manda todo: se compara. */
export function substantiveChanged(
  before: Partial<Record<(typeof SUBSTANTIVE_FIELDS)[number], Value>>,
  patch: Partial<Record<(typeof SUBSTANTIVE_FIELDS)[number], Value>>,
): boolean {
  return SUBSTANTIVE_FIELDS.some(
    (f) => patch[f] !== undefined && norm(patch[f]) !== norm(before[f]),
  );
}

/**
 * Lo que un borrador debe tener antes de enviarse a revisión: fecha, descripción
 * y el lugar completo según su tipo. Devuelve los nombres de los campos que faltan.
 */
export function missingForSubmit(e: {
  startDate: Date | null;
  endDate?: Date | null;
  description: string | null;
  locationKind: LocationKind;
  venueId: string | null;
  placeName: string | null;
  address: string | null;
  streamingUrl: string | null;
}): string[] {
  const missing: string[] = [];
  if (!e.startDate) missing.push('startDate');
  if (!e.description?.trim()) missing.push('description');
  if (e.locationKind === LocationKind.EXTERNAL) {
    if (!e.placeName?.trim()) missing.push('placeName');
    if (!e.address?.trim()) missing.push('address');
  } else if (e.locationKind === LocationKind.VIRTUAL) {
    if (!e.streamingUrl) missing.push('streamingUrl');
  } else {
    if (!e.venueId) missing.push('venueId');
    // La solicitud al espacio necesita la franja entera.
    if (!e.endDate) missing.push('endDate');
  }
  return missing;
}

export interface LocationInput {
  locationKind?: LocationKind;
  venueId?: string;
  placeName?: string;
  address?: string;
  locationUrl?: string;
  streamingUrl?: string;
}

/**
 * Deja solo los campos del tipo de lugar y pone en null los demás, para que
 * cambiar de presencial a virtual no deje una dirección vieja. Sin
 * `locationKind` no se toca el lugar. `partial` admite un lugar a medias (un
 * borrador); lo completo se exige al enviar o al editar un evento enviado.
 */
export function normalizeLocation(input: LocationInput, partial = false) {
  const { locationKind, venueId, placeName, address, locationUrl, streamingUrl } =
    input;
  const rest = { venueId, placeName, address, locationUrl, streamingUrl };
  if (!locationKind) {
    if (Object.values(rest).some((v) => v !== undefined)) {
      throw new BadRequestException('locationKind is required to change the place');
    }
    return {};
  }
  if (locationKind === LocationKind.VENUE && !venueId && !partial) {
    throw new BadRequestException('venueId is required for a venue');
  }
  const external = locationKind === LocationKind.EXTERNAL;
  return {
    locationKind,
    venueId: locationKind === LocationKind.VENUE ? venueId : null,
    placeName: external ? (placeName ?? null) : null,
    address: external ? (address ?? null) : null,
    locationUrl: external ? (locationUrl ?? null) : null,
    streamingUrl:
      locationKind === LocationKind.VIRTUAL ? (streamingUrl ?? null) : null,
  };
}
