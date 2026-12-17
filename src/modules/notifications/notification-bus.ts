import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import type { NotificationView } from './notifications.interface';

/** Streams abiertos por persona. El que excede cierra el más viejo. */
export const MAX_STREAMS_PER_USER = 5;

/**
 * Aviso sin fila en Postgres. No lleva `seq`, así que no entra en el replay
 * de `Last-Event-ID`: si se pierde, el cliente se resincroniza al reconectar.
 *   - `counts-stale`: algo que la persona cuenta cambió en esa institución
 *     (`institutionId: null`: en cualquiera). Solo ids de institución y claves.
 *   - `read`: la persona marcó leídas en otra pestaña u otro dispositivo.
 */
export type BusSignal =
  | { kind: 'signal'; type: 'counts-stale'; data: { institutionId: string | null; keys: string[] } }
  | { kind: 'signal'; type: 'read'; data: { uids: string[] } | { all: true; institutionId: string | null } };

export type BusMessage = NotificationView | BusSignal;

export const isSignal = (m: BusMessage): m is BusSignal =>
  (m as BusSignal).kind === 'signal';

/**
 * Timbre en memoria: reparte la notificación recién creada a los streams SSE
 * abiertos en ESTE proceso. Si se pierde, la fila en Postgres sigue ahí.
 *
 * ponytail: un solo proceso. Con réplicas del backend o un worker que cree
 * notificaciones, esta clase pasa a `LISTEN/NOTIFY` o Redis Pub/Sub en una
 * instancia propia (nunca `redis-auth`). Plan § 2.2.
 */
@Injectable()
export class NotificationBus {
  private readonly streams = new Map<string, Subject<BusMessage>[]>();

  /**
   * Stream de una persona. El sexto cierra el más viejo en vez de rechazar el
   * nuevo: tras un corte de red el socket muerto solo se detecta al escribir
   * el siguiente heartbeat, y el que vuelve es el legítimo.
   */
  stream(userId: string): Observable<BusMessage> {
    return new Observable<BusMessage>((subscriber) => {
      const subject = new Subject<BusMessage>();
      const inner = subject.subscribe(subscriber);
      const list = [...(this.streams.get(userId) ?? []), subject];
      while (list.length > MAX_STREAMS_PER_USER) list.shift()!.complete();
      this.streams.set(userId, list);

      return () => {
        inner.unsubscribe();
        const rest = (this.streams.get(userId) ?? []).filter((s) => s !== subject);
        if (rest.length) this.streams.set(userId, rest);
        else this.streams.delete(userId);
      };
    });
  }

  publish(rows: NotificationView[]) {
    for (const row of rows) {
      for (const subject of this.streams.get(row.userId) ?? []) subject.next(row);
    }
  }

  /** Un aviso a los streams abiertos de cada persona. */
  signal(userIds: Iterable<string>, message: Omit<BusSignal, 'kind'>) {
    const signal = { kind: 'signal', ...message } as BusSignal;
    for (const userId of new Set(userIds)) {
      for (const subject of this.streams.get(userId) ?? []) subject.next(signal);
    }
  }

  /** Para el log de operación: cuántos streams hay abiertos. */
  openStreams(): number {
    let n = 0;
    for (const list of this.streams.values()) n += list.length;
    return n;
  }
}
