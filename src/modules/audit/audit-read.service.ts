import {
  BadRequestException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MongoError, type Filter } from 'mongodb';
import { PrismaService } from 'src/prisma/prisma.service';
import { MongoAuditSink } from './mongo-audit.sink';
import type { AuditEvent, AuthEvent } from './audit.types';
import type {
  AuditEventDto,
  AuditEventsPageDto,
  AuditEventsQueryDto,
  AuditInstitutionOptionDto,
  AuthEventDto,
  AuthEventsPageDto,
  AuthEventsQueryDto,
  AuthSummaryDto,
  PlatformAuditEventsQueryDto,
} from './Audit.dto';

export const PAGE_SIZE = 25;
// Colombia no tiene horario de verano: el día va de 00:00 a 00:00 en UTC−5.
const BOGOTA_OFFSET = '-05:00';
const FAILED_KINDS = ['login_failed', 'password_code_failed'];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const at = new Date(iso);
  if (!id || Number.isNaN(at.getTime())) {
    throw new BadRequestException('Cursor inválido');
  }
  return { at, id };
}

/** Página por `(fecha, _id)` descendente: estable aunque entren registros nuevos. */
function after(field: string, cursor: string): Record<string, unknown> {
  const { at, id } = decodeCursor(cursor);
  return { $or: [{ [field]: { $lt: at } }, { [field]: at, _id: { $lt: id } }] };
}

function range(
  field: string,
  from?: string,
  to?: string,
): Record<string, unknown> {
  if (!from && !to) return {};
  return {
    [field]: {
      ...(from && { $gte: new Date(from) }),
      ...(to && { $lt: new Date(to) }),
    },
  };
}

/** MongoDB caído en una lectura: 503 con mensaje, no un 500. */
function unavailable(error: unknown): never {
  if (error instanceof MongoError) {
    throw new ServiceUnavailableException(
      'La auditoría no está disponible en este momento',
    );
  }
  throw error;
}

/**
 * Lectura de la auditoría. La vista del director solo se alcanza por
 * `listForInstitution`, que exige la institución como argumento: ninguna
 * query del director puede salir sin `institution.id`.
 */
@Injectable()
export class AuditReadService {
  constructor(
    private readonly mongo: MongoAuditSink,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /** Director: cambios de su institución, sin IP. */
  async listForInstitution(
    institutionId: string,
    query: AuditEventsQueryDto,
  ): Promise<AuditEventsPageDto> {
    if (!institutionId) throw new Error('listForInstitution sin institución');
    const filter = await this.eventFilter(query, false);
    const page = await this.findEvents(
      { ...filter, 'institution.id': institutionId },
      query.cursor,
    );
    return {
      ...page,
      items: page.items.map(({ client, ...e }) => ({
        ...e,
        client: { userAgent: client.userAgent },
      })),
    };
  }

  /** Equipo de Quyca: todas las instituciones, con IP. */
  async listAll(
    query: PlatformAuditEventsQueryDto,
  ): Promise<AuditEventsPageDto> {
    const filter = await this.eventFilter(query, true);
    if (query.institutionId) filter['institution.id'] = query.institutionId;
    if (query.ip) filter['client.ip'] = query.ip;
    return this.findEvents(filter, query.cursor);
  }

  async listAuth(query: AuthEventsQueryDto): Promise<AuthEventsPageDto> {
    const filter: Filter<AuthEvent> = {
      ...range('lastAt', query.from, query.to),
      ...(query.kind && { kind: query.kind }),
      ...(query.institutionId && { institutionIds: query.institutionId }),
    };
    const q = query.q?.trim();
    if (q) {
      const re = new RegExp(escapeRegex(q), 'i');
      filter.$and = [
        {
          $or: [
            { 'account.name': re },
            { 'account.email': re },
            { 'client.ip': q },
          ],
        },
      ];
    }
    const page = await this.page<AuthEvent>(
      'auth_events',
      'lastAt',
      filter,
      query.cursor,
    );
    const names = await this.institutionNames(
      page.docs.flatMap((d) => d.institutionIds),
    );
    return {
      total: page.total,
      nextCursor: page.nextCursor,
      items: page.docs.map((e) => ({
        ...toAuthDto(e),
        institutions: e.institutionIds.map((id) => ({
          id,
          name: names.get(id) ?? null,
        })),
      })),
    };
  }

  async summary(day?: string): Promise<AuthSummaryDto> {
    const date =
      day ?? new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
    const from = new Date(`${date}T00:00:00${BOGOTA_OFFSET}`);
    if (Number.isNaN(from.getTime())) {
      throw new BadRequestException('Día inválido');
    }
    const to = new Date(from.getTime() + 86_400_000);
    const isFailed = { $in: ['$kind', FAILED_KINDS] };
    const count = (cond: unknown) => ({ $sum: { $cond: [cond, 1, 0] } });
    const [row] = await this.mongo
      .db()
      .collection<AuthEvent>('auth_events')
      .aggregate<Omit<AuthSummaryDto, 'day'>>([
        { $match: { lastAt: { $gte: from, $lt: to } } },
        {
          $group: {
            _id: null,
            failedGroups: count(isFailed),
            failedAttempts: { $sum: { $cond: [isFailed, '$attempts', 0] } },
            rateLimited: { $sum: { $ifNull: ['$reasons.rate_limited', 0] } },
            passwordChanges: count({ $eq: ['$kind', 'password_changed'] }),
            codesRequested: count({
              $eq: ['$kind', 'password_code_requested'],
            }),
          },
        },
        { $project: { _id: 0 } },
      ])
      .toArray()
      .catch(unavailable);
    return {
      day: date,
      failedGroups: row?.failedGroups ?? 0,
      failedAttempts: row?.failedAttempts ?? 0,
      rateLimited: row?.rateLimited ?? 0,
      passwordChanges: row?.passwordChanges ?? 0,
      codesRequested: row?.codesRequested ?? 0,
    };
  }

  /** Opciones del filtro "Institución" del equipo de Quyca. */
  async institutions(): Promise<AuditInstitutionOptionDto[]> {
    const rows = await this.prisma.institution.findMany({
      select: { uid: true, name: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((r) => ({ id: r.uid, name: r.name }));
  }

  /**
   * "Persona": nombre, o correo resuelto a su cuenta (los registros no guardan
   * el correo de quien actúa). En la plataforma, también una IP exacta.
   */
  private async eventFilter(
    query: AuditEventsQueryDto,
    withIp: boolean,
  ): Promise<Filter<AuditEvent>> {
    const filter: Filter<AuditEvent> = {
      ...range('occurredAt', query.from, query.to),
      ...(query.category && { 'action.category': query.category }),
      ...(query.userId && { 'actor.userId': query.userId }),
    };
    const q = query.q?.trim();
    if (q) {
      const or: Filter<AuditEvent>[] = [
        { 'actor.name': new RegExp(escapeRegex(q), 'i') },
      ];
      if (q.includes('@')) {
        const credential = await this.prisma.credentials.findUnique({
          where: { mail: q.toLowerCase() },
          select: { uid: true },
        });
        if (credential) or.push({ 'actor.userId': credential.uid });
      }
      if (withIp) or.push({ 'client.ip': q });
      filter.$and = [{ $or: or }];
    }
    return filter;
  }

  private async findEvents(
    filter: Filter<AuditEvent>,
    cursor?: string,
  ): Promise<AuditEventsPageDto> {
    const page = await this.page<AuditEvent>(
      'audit_events',
      'occurredAt',
      filter,
      cursor,
    );
    return {
      total: page.total,
      nextCursor: page.nextCursor,
      items: page.docs.map(toEventDto),
    };
  }

  /** 25 documentos desde el cursor, y el total del filtro sin el cursor. */
  private async page<T extends AuditEvent | AuthEvent>(
    collectionName: 'audit_events' | 'auth_events',
    dateField: 'occurredAt' | 'lastAt',
    filter: Filter<T>,
    cursor?: string,
  ): Promise<{ docs: T[]; total: number; nextCursor: string | null }> {
    const collection = this.mongo.db().collection<T>(collectionName);
    const paged = (
      cursor ? { $and: [filter, after(dateField, cursor)] } : filter
    ) as Filter<T>;
    const [docs, total] = await Promise.all([
      collection
        .find(paged)
        .sort({ [dateField]: -1, _id: -1 })
        .limit(PAGE_SIZE + 1)
        .toArray() as Promise<T[]>,
      collection.countDocuments(filter),
    ]).catch(unavailable);
    const items = docs.slice(0, PAGE_SIZE);
    const last = items[items.length - 1] as unknown as
      | Record<string, Date | string>
      | undefined;
    return {
      docs: items,
      total,
      nextCursor:
        docs.length > PAGE_SIZE && last
          ? encodeCursor(last[dateField] as Date, String(last._id))
          : null,
    };
  }

  private async institutionNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await this.prisma.institution.findMany({
      where: { uid: { in: unique } },
      select: { uid: true, name: true },
    });
    return new Map(rows.map((r) => [r.uid, r.name]));
  }
}

function toEventDto(e: AuditEvent): AuditEventDto {
  return {
    id: e._id,
    occurredAt: e.occurredAt.toISOString(),
    institution: e.institution,
    actor: e.actor,
    action: e.action,
    target: e.target,
    statusCode: e.outcome.statusCode,
    client: e.client,
  };
}

function toAuthDto(e: AuthEvent): Omit<AuthEventDto, 'institutions'> {
  return {
    id: e._id,
    kind: e.kind,
    account: e.account,
    institutionIds: e.institutionIds,
    client: e.client,
    firstAt: e.firstAt.toISOString(),
    lastAt: e.lastAt.toISOString(),
    attempts: e.attempts,
    reasons: e.reasons,
  };
}
