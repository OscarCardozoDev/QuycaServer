import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationEmailStatus } from 'src/generated/prisma/client';
import { CATALOG, isNotificationType } from './notification-catalog';
import { NotificationsService } from './notifications.service';
import { NotificationBus } from './notification-bus';

const PASS_MS = 60_000;
const PURGE_MS = 60 * 60_000;
const METRICS_MS = 5 * 60_000;
/** Tope por pasada: la cuota de Resend (riesgo 3 de Decisiones/Rate-Limiting). */
const BATCH = 50;
const MAX_ATTEMPTS = 3;

type Data = Record<string, string | number | boolean | null>;

/**
 * Despachador de correo. La fila `PENDING` es el pedido de envío (outbox en la
 * misma base): un reinicio o Resend caído demoran el correo, no lo pierden.
 * También corre la purga diaria y deja en el log cuántos streams hay abiertos.
 *
 * ponytail: `setInterval` en un solo proceso. Con réplicas, la consulta pasa
 * a `FOR UPDATE SKIP LOCKED` para que dos instancias no manden lo mismo.
 */
@Injectable()
export class NotificationMailer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationMailer.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly bus: NotificationBus,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test') return;
    this.timers = [
      setInterval(() => void this.pass(), PASS_MS),
      setInterval(() => void this.purge(), PURGE_MS),
      setInterval(() => this.metrics(), METRICS_MS),
    ];
  }

  onModuleDestroy() {
    this.timers.forEach(clearInterval);
  }

  /** Streams abiertos y memoria: una fuga se ve como streams que no bajan. */
  private metrics() {
    const { rss, heapUsed } = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1_048_576);
    this.logger.log(
      `Streams abiertos: ${this.bus.openStreams()}; rss ${mb(rss)} MB; heap ${mb(heapUsed)} MB`,
    );
  }

  private async purge() {
    try {
      const n = await this.notifications.purge();
      this.logger.log(`Purga: ${n} notificaciones vencidas; streams abiertos: ${this.bus.openStreams()}`);
    } catch (error) {
      this.logger.error('Falló la purga de notificaciones', error as Error);
    }
  }

  /** Una pasada: las PENDING vencidas, agrupadas en un correo por persona. */
  async pass() {
    if (this.running) return;
    this.running = true;
    try {
      const due = await this.prisma.notification.findMany({
        where: {
          emailStatus: NotificationEmailStatus.PENDING,
          emailNotBefore: { lte: new Date() },
        },
        orderBy: { seq: 'asc' },
        take: BATCH,
        select: {
          uid: true,
          userId: true,
          type: true,
          data: true,
          readAt: true,
          emailAttempts: true,
          institution: { select: { name: true } },
        },
      });

      const byUser = new Map<string, typeof due>();
      for (const n of due) byUser.set(n.userId, [...(byUser.get(n.userId) ?? []), n]);

      for (const [userId, rows] of byUser) {
        const keep: typeof due = [];
        const skip: typeof due = [];
        for (const n of rows) {
          const muted =
            !isNotificationType(n.type) ||
            (await this.notifications.emailMuted(userId, CATALOG[n.type].category));
          (n.readAt || muted ? skip : keep).push(n);
        }
        if (skip.length) {
          await this.setStatus(skip.map((n) => n.uid), NotificationEmailStatus.SKIPPED);
        }
        if (!keep.length) continue;

        const sent = await this.send(userId, keep);
        if (sent) {
          await this.setStatus(keep.map((n) => n.uid), NotificationEmailStatus.SENT);
        } else {
          for (const n of keep) await this.retry(n.uid, n.emailAttempts + 1);
        }
      }
    } catch (error) {
      this.logger.error('Falló la pasada de correo', error as Error);
    } finally {
      this.running = false;
    }
  }

  private setStatus(uids: string[], emailStatus: NotificationEmailStatus) {
    return this.prisma.notification.updateMany({
      where: { uid: { in: uids } },
      data: { emailStatus },
    });
  }

  /** Backoff 2, 4 min; al tercer fallo, FAILED y log. */
  private async retry(uid: string, attempts: number) {
    const failed = attempts >= MAX_ATTEMPTS;
    if (failed) this.logger.error(`Correo de la notificación ${uid} falló ${attempts} veces`);
    await this.prisma.notification.update({
      where: { uid },
      data: {
        emailAttempts: attempts,
        emailStatus: failed ? NotificationEmailStatus.FAILED : NotificationEmailStatus.PENDING,
        emailNotBefore: new Date(Date.now() + 2 ** attempts * 60_000),
      },
    });
  }

  private async send(
    userId: string,
    rows: { type: string; data: unknown; institution: { name: string } | null }[],
  ): Promise<boolean> {
    const from = this.config.get<string>('config.emailFrom');
    const key = this.config.get<string>('config.resendKey');
    const front = this.config.get<string>('config.frontendUrl')?.replace(/\/+$/, '');
    const cred = await this.prisma.credentials.findUnique({
      where: { uid: userId },
      select: { mail: true },
    });
    if (!from || !key || !front || !cred) {
      this.logger.error('Correo de notificación sin config.emailFrom, resendKey, frontendUrl o destinatario');
      return false;
    }

    const parts = rows.map((n) => {
      const data = (n.data ?? {}) as Data;
      const t = isNotificationType(n.type) ? CATALOG[n.type].mail?.(data) : undefined;
      const mail = t ?? { subject: 'Tienes una notificación nueva en Quyca', line: '' };
      const where = n.institution ? ` (${n.institution.name})` : '';
      return { subject: mail.subject, text: `• ${mail.subject}${where}. ${mail.line}`.trim() };
    });
    const subject =
      parts.length === 1 ? parts[0].subject : `Tienes ${parts.length} avisos en Quyca`;

    try {
      const { error } = await new Resend(key).emails.send({
        from,
        to: cred.mail,
        subject,
        text: [
          ...parts.map((p) => p.text),
          '',
          `Entra a Quyca para ver el detalle: ${front}/dashboard/notificaciones`,
          '',
          `Gestiona tus notificaciones: ${front}/dashboard/configuraciones`,
        ].join('\n'),
      });
      if (error) {
        this.logger.error('Resend rechazó un correo de notificación', JSON.stringify(error));
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error('Error enviando un correo de notificación', error as Error);
      return false;
    }
  }
}
