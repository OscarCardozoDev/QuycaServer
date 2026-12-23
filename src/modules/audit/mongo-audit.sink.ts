import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { MongoClient, MongoServerError, type Db } from 'mongodb';
import type { AuthEvent, PendingWrite } from './audit.types';

const DUPLICATE_KEY = 11000;

/**
 * Cliente de la base `quyca_audit`. La conexión es perezosa: el backend
 * arranca aunque MongoDB esté caído, y cada operación falla en 2 s si no hay
 * servidor (`serverSelectionTimeoutMS`), para que el registro pase al respaldo.
 */
@Injectable()
export class MongoAuditSink implements OnModuleDestroy {
  private client: MongoClient | null = null;

  get enabled(): boolean {
    return Boolean(process.env.AUDIT_MONGO_URL);
  }

  db(): Db {
    const url = process.env.AUDIT_MONGO_URL;
    if (!url) throw new Error('AUDIT_MONGO_URL no está definida');
    this.client ??= new MongoClient(url, {
      serverSelectionTimeoutMS: 2000,
      connectTimeoutMS: 2000,
      socketTimeoutMS: 5000,
      maxPoolSize: 20,
    });
    return this.client.db();
  }

  async write(write: PendingWrite): Promise<void> {
    if (write.op === 'group') return this.addAttempt(write.doc, write.reason);
    try {
      await this.db()
        .collection(write.collection)
        .insertOne(write.doc as never);
    } catch (error) {
      // Ya estaba: un reenvío del drenador. El `_id` es la idempotencia.
      if (!(error instanceof MongoServerError && error.code === DUPLICATE_KEY))
        throw error;
    }
  }

  /** Inserta en orden y sin detenerse en duplicados: un reenvío no cuenta dos veces. */
  async writeMany(writes: PendingWrite[]): Promise<void> {
    for (const collection of ['audit_events', 'auth_events'] as const) {
      const docs = writes
        .filter((w) => w.collection === collection && w.op === 'insert')
        .map((w) => w.doc);
      if (!docs.length) continue;
      try {
        await this.db()
          .collection(collection)
          .insertMany(docs as never[], { ordered: false });
      } catch (error) {
        const writeErrors = (error as { writeErrors?: { code: number }[] })
          .writeErrors;
        const onlyDuplicates =
          Array.isArray(writeErrors) &&
          writeErrors.length > 0 &&
          writeErrors.every((e) => e.code === DUPLICATE_KEY);
        if (!onlyDuplicates) throw error;
      }
    }
    for (const w of writes) {
      if (w.op === 'group') await this.addAttempt(w.doc, w.reason);
    }
  }

  private async addAttempt(
    doc: AuthEvent,
    reason: string,
    retry = true,
  ): Promise<void> {
    const { _id, firstAt, lastAt, ...base } = doc;
    try {
      await this.db()
        .collection<AuthEvent>('auth_events')
        .updateOne(
          { _id },
          {
            $setOnInsert: {
              schemaVersion: base.schemaVersion,
              kind: base.kind,
              account: base.account,
              institutionIds: base.institutionIds,
              client: base.client,
              firstAt,
            },
            $max: { lastAt },
            $inc: { attempts: 1, [`reasons.${reason}`]: 1 },
          },
          { upsert: true },
        );
    } catch (error) {
      // Dos upserts simultáneos del mismo grupo: el segundo choca con el
      // `_id` recién creado y, reintentado, suma sobre él.
      if (
        retry &&
        error instanceof MongoServerError &&
        error.code === DUPLICATE_KEY
      ) {
        return this.addAttempt(doc, reason, false);
      }
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.close();
  }
}
