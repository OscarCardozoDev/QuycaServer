import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { MongoAuditSink } from './mongo-audit.sink';
import { BufferAuditSink } from './buffer-audit.sink';
import { AuditService } from './Audit.service';

export const DRAIN_INTERVAL_MS = 30_000;
const BATCH = 500;

/**
 * Cada 30 s pasa a MongoDB lo que quedó en `audit_buffer`. Un `_id` repetido
 * es un registro ya enviado: se ignora. Si MongoDB sigue caído, las filas
 * vuelven a la tabla y se reintenta en la próxima vuelta.
 */
@Injectable()
export class BufferDrainer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AuditDrainer');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly mongo: MongoAuditSink,
    private readonly buffer: BufferAuditSink,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    if (!this.mongo.enabled || !this.buffer.enabled) return;
    this.timer = setInterval(() => void this.drain(), DRAIN_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Vacía el respaldo por tandas. Devuelve cuántos registros reenvió. */
  async drain(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let total = 0;
    try {
      for (;;) {
        const sent = await this.buffer.drain(
          (writes) => this.mongo.writeMany(writes),
          BATCH,
        );
        total += sent;
        if (sent < BATCH) break;
      }
      this.audit.markMongoUp();
      if (total)
        this.logger.log(`${total} registros reenviados desde audit_buffer`);
    } catch (error) {
      this.logger.warn(`audit_buffer sigue con pendientes: ${String(error)}`);
    } finally {
      this.running = false;
    }
    return total;
  }
}
