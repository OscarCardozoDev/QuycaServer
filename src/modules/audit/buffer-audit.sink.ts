import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { PendingWrite } from './audit.types';

/**
 * Respaldo en `audit_buffer.pending_event` (Postgres) mientras MongoDB no
 * responde. Rol y conexión propios, sin Prisma: el esquema no está en
 * `schema.prisma` y el rol solo tiene SELECT, INSERT y DELETE.
 */
@Injectable()
export class BufferAuditSink implements OnModuleDestroy {
  private pool: Pool | null = null;

  get enabled(): boolean {
    return Boolean(process.env.AUDIT_BUFFER_DATABASE_URL);
  }

  private getPool(): Pool {
    const url = process.env.AUDIT_BUFFER_DATABASE_URL;
    if (!url) throw new Error('AUDIT_BUFFER_DATABASE_URL no está definida');
    this.pool ??= new Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 2000,
    });
    return this.pool;
  }

  async save(write: PendingWrite): Promise<void> {
    // Id propio de la fila: varios intentos de un mismo grupo comparten el `_id` del documento.
    await this.getPool().query(
      'INSERT INTO audit_buffer.pending_event (id, collection, op, payload) VALUES ($1, $2, $3, $4)',
      [uuidv7(), write.collection, write.op, JSON.stringify(write)],
    );
  }

  /**
   * Saca hasta `limit` pendientes y se los pasa a `send`. Si `send` falla, la
   * transacción se deshace y las filas vuelven. `DELETE … RETURNING` bloquea
   * las filas sin `FOR UPDATE`, que pediría el privilegio UPDATE.
   */
  async drain(
    send: (writes: PendingWrite[]) => Promise<void>,
    limit = 500,
  ): Promise<number> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{
        payload: PendingWrite;
        created_at: Date;
      }>(
        `DELETE FROM audit_buffer.pending_event
          WHERE id IN (SELECT id FROM audit_buffer.pending_event ORDER BY created_at LIMIT $1)
          RETURNING payload, created_at`,
        [limit],
      );
      if (rows.length) {
        rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
        await send(rows.map((r) => reviveDates(r.payload)));
      }
      await client.query('COMMIT');
      return rows.length;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async count(): Promise<number> {
    const { rows } = await this.getPool().query<{ n: string }>(
      'SELECT count(*) AS n FROM audit_buffer.pending_event',
    );
    return Number(rows[0].n);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}

/** El `jsonb` devuelve las fechas como texto; MongoDB las necesita como `Date`. */
export function reviveDates(write: PendingWrite): PendingWrite {
  const doc = write.doc as unknown as Record<string, unknown>;
  for (const key of ['occurredAt', 'firstAt', 'lastAt']) {
    if (typeof doc[key] === 'string') doc[key] = new Date(doc[key]);
  }
  return write;
}
