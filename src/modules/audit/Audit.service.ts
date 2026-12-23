import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { PrismaService } from 'src/prisma/prisma.service';
import { MongoAuditSink } from './mongo-audit.sink';
import { BufferAuditSink } from './buffer-audit.sink';
import type {
  AuditClient,
  AuditEvent,
  AuthEvent,
  AuthEventKind,
  AuthEventReason,
  PendingWrite,
} from './audit.types';

/** Escrituras en vuelo antes de descartar: MongoDB y Postgres lentos no se comen la memoria. */
export const MAX_IN_FLIGHT = 1000;
/** Ventana fija de agrupación de intentos fallidos. */
export const GROUP_WINDOW_MS = 5 * 60_000;
/** Tras un fallo de MongoDB, cuánto se escribe directo al respaldo antes de reintentar. */
const MONGO_BACKOFF_MS = 30_000;
const ACCOUNT_CACHE_MS = 5 * 60_000;

const GROUPED_KINDS: ReadonlySet<AuthEventKind> = new Set([
  'login_failed',
  'password_code_failed',
]);

type Account = Pick<AuthEvent, 'account' | 'institutionIds'>;

export interface RecordAuthInput {
  kind: AuthEventKind;
  /** Uno de los dos: la cuenta se busca por correo o por uid. */
  email?: string;
  userId?: string;
  reason?: AuthEventReason;
  client: AuditClient;
}

/**
 * Registro de auditoría. Ningún método lanza ni hace esperar al request: el
 * registro se escribe en MongoDB y, si no responde, en `audit_buffer`.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');
  private inFlight = 0;
  private mongoDownUntil = 0;
  // Correo → cuenta (o null si no existe). Una ráfaga de 429 sobre el mismo
  // correo no se convierte en una consulta a Postgres por intento.
  private readonly accountCache = new Map<
    string,
    { at: number; account: Account | null }
  >();

  constructor(
    private readonly mongo: MongoAuditSink,
    private readonly buffer: BufferAuditSink,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /** Un cambio en `audit_events`. */
  record(event: Omit<AuditEvent, '_id' | 'schemaVersion'>): void {
    this.track(() =>
      this.write({
        collection: 'audit_events',
        op: 'insert',
        doc: { _id: uuidv7(), schemaVersion: 1, ...event },
      }),
    );
  }

  /** Un evento de sesión o contraseña. Correo inexistente: no se registra. */
  recordAuth(input: RecordAuthInput): void {
    this.track(async () => {
      const account = await this.findAccount(input);
      if (!account) return;
      const now = new Date();
      const kind = input.kind;
      const grouped = GROUPED_KINDS.has(kind);
      const doc: AuthEvent = {
        _id: grouped
          ? groupKey(kind, account.account.email, input.client.ip, now)
          : uuidv7(),
        schemaVersion: 1,
        kind,
        ...account,
        client: input.client,
        firstAt: now,
        lastAt: now,
        attempts: 1,
        reasons: input.reason ? { [input.reason]: 1 } : {},
      };
      await this.write(
        grouped
          ? {
              collection: 'auth_events',
              op: 'group',
              doc,
              reason: input.reason ?? 'wrong_password',
            }
          : { collection: 'auth_events', op: 'insert', doc },
      );
    });
  }

  /** Lo llama el drenador cuando MongoDB vuelve a responder. */
  markMongoUp(): void {
    this.mongoDownUntil = 0;
  }

  /** Para specs y para cerrar limpio: espera las escrituras en curso. */
  get pending(): number {
    return this.inFlight;
  }

  private track(task: () => Promise<void>): void {
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.logger.error(
        'Registro descartado: demasiadas escrituras de auditoría en vuelo',
      );
      return;
    }
    this.inFlight++;
    task()
      .catch((error: unknown) =>
        this.logger.error(`Registro perdido: ${String(error)}`),
      )
      .finally(() => this.inFlight--);
  }

  private async write(write: PendingWrite): Promise<void> {
    if (this.mongo.enabled && Date.now() >= this.mongoDownUntil) {
      try {
        await this.mongo.write(write);
        return;
      } catch (error) {
        this.mongoDownUntil = Date.now() + MONGO_BACKOFF_MS;
        this.logger.warn(
          `MongoDB no responde, el registro pasa a audit_buffer: ${String(error)}`,
        );
      }
    }
    if (!this.buffer.enabled) throw new Error('sin MongoDB ni audit_buffer');
    await this.buffer.save(write);
  }

  private async findAccount(input: RecordAuthInput): Promise<Account | null> {
    const key = input.email
      ? `mail:${input.email.trim().toLowerCase()}`
      : `uid:${input.userId}`;
    const cached = this.accountCache.get(key);
    if (cached && Date.now() - cached.at < ACCOUNT_CACHE_MS)
      return cached.account;

    const credential = await this.prisma.credentials.findUnique({
      where: input.email
        ? { mail: input.email.trim().toLowerCase() }
        : { uid: input.userId },
      select: { uid: true, mail: true },
    });
    let account: Account | null = null;
    if (credential) {
      const [user, memberships] = await Promise.all([
        this.prisma.users.findUnique({
          where: { uid: credential.uid },
          select: { name: true, lastName: true },
        }),
        this.prisma.userInstitution.findMany({
          where: { userId: credential.uid, isActive: true },
          select: { institutionId: true, contextRole: true },
          orderBy: { joinedAt: 'asc' },
        }),
      ]);
      account = {
        account: {
          userId: credential.uid,
          email: credential.mail,
          name: user ? `${user.name} ${user.lastName}`.trim() : null,
          role: memberships[0]?.contextRole ?? null,
        },
        institutionIds: memberships.map((m) => m.institutionId),
      };
    }
    // ponytail: borrado total al pasar de 10 000 correos; un LRU si algún día importa.
    if (this.accountCache.size > 10_000) this.accountCache.clear();
    this.accountCache.set(key, { at: Date.now(), account });
    return account;
  }
}

/** `sha256(kind + correo + IP + ventana de 5 min)`: todos los intentos de la ventana caen en un documento. */
export function groupKey(
  kind: string,
  email: string,
  ip: string | null,
  at: Date,
): string {
  const window = Math.floor(at.getTime() / GROUP_WINDOW_MS);
  return createHash('sha256')
    .update(`${kind}|${email.toLowerCase()}|${ip ?? ''}|${window}`)
    .digest('hex');
}
