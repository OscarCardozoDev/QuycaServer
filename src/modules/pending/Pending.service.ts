import { Injectable } from '@nestjs/common';
import { ProductService } from 'src/modules/products/Product.service';
import { EventService } from 'src/modules/events/Event.service';
import { VenueBookingService } from 'src/modules/venues/Venue-booking.service';
import { LessonService } from 'src/modules/lessons/Lesson.service';
import { effectivePermissionsOf } from 'src/permissions/effective';
import {
  COUNTER_KEYS,
  COUNTER_PERMISSION,
  type CounterKey,
} from './pending-counters';
import type { PendingCountsInput } from './Pending.interface';

export interface PendingCount {
  count: number;
  /** Solo `review-art`: obras por revisar por grupo. */
  byGroup?: Record<string, number>;
}

export type PendingCounts = Partial<Record<CounterKey, PendingCount>>;

/**
 * Los contadores del sidebar en una petición, con `COUNT` y sin bajar listas.
 * Cada consulta vive en el módulo dueño del dato; acá solo se reparte por
 * permiso efectivo (rol de la institución activa ∩ features de su tipo).
 */
@Injectable()
export class PendingService {
  constructor(
    private readonly products: ProductService,
    private readonly events: EventService,
    private readonly bookings: VenueBookingService,
    private readonly lessons: LessonService,
  ) {}

  async counts(input: PendingCountsInput): Promise<PendingCounts> {
    const allowed = new Set(
      effectivePermissionsOf(input.contextRole, input.institutionType),
    );
    const keys = COUNTER_KEYS.filter((k) => allowed.has(COUNTER_PERMISSION[k]));
    const entries = await Promise.all(
      keys.map(
        async (k): Promise<[CounterKey, PendingCount]> => [
          k,
          await this.count(k, input),
        ],
      ),
    );
    return Object.fromEntries(entries) as PendingCounts;
  }

  private async count(
    key: CounterKey,
    input: PendingCountsInput,
  ): Promise<PendingCount> {
    switch (key) {
      case 'review-art':
        return this.products.countReviewQueue({
          uid: input.uid,
          contextRole: input.contextRole,
        });
      case 'invitations':
        return { count: await this.events.countPendingInvitations(input.uid) };
      case 'review-events':
        return { count: await this.events.countPendingReview() };
      case 'venue-requests':
        return { count: await this.bookings.countPending() };
      case 'lessons':
        return { count: await this.lessons.countPendingReview() };
    }
  }
}
