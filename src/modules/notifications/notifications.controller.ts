import {
  Body,
  Controller,
  Get,
  Headers,
  MessageEvent,
  Param,
  Patch,
  Put,
  Query,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ReplaySubject,
  from,
  interval,
  last,
  map,
  merge,
  of,
  takeUntil,
  timer,
  finalize,
  type Observable,
} from 'rxjs';
import { AuthGuard } from 'src/guards/jwt.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import { AnySession } from 'src/permissions/permissions';
import type { JwtPayload } from 'src/interface/jwtPayload';
import { NotificationsService, MAX_REPLAY } from './notifications.service';
import { NotificationBus } from './notification-bus';
import type { NotificationView } from './notifications.interface';
import {
  ListNotificationsDto,
  NotificationParamsDto,
  ReadAllDto,
  UnreadCountDto,
  UpdatePreferencesDto,
} from './notifications.dto';

/** < `proxy_read_timeout` (300 s) de nginx. */
const HEARTBEAT_MS = 25_000;
const SEQ = /^\d{1,19}$/;

/**
 * La bandeja es de la persona, no del tenant: ninguna ruta pide
 * `X-Institution-Slug` ni `TenantGuard`. Todo filtra por el `uid` del JWT.
 */
@ApiTags('notifications')
@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(
    private readonly service: NotificationsService,
    private readonly bus: NotificationBus,
  ) {}

  @AnySession()
  @Get()
  @ApiOperation({ summary: 'Bandeja por cursor; sin institutionId, todas' })
  list(@CurrentUser('uid') userId: string, @Query() q: ListNotificationsDto) {
    return this.service.list({ ...q, userId, limit: q.limit ?? 20 });
  }

  @AnySession()
  @Get('unread-count')
  @ApiOperation({ summary: 'No leídas: total, sin ver y por institución' })
  unreadCount(@CurrentUser('uid') userId: string, @Query() q: UnreadCountDto) {
    return this.service.unreadCount(userId, q.sinceSeq);
  }

  @AnySession()
  @Patch('read-all')
  @ApiOperation({ summary: 'Marcar todas como leídas, o las de una institución' })
  readAll(@CurrentUser('uid') userId: string, @Body() dto: ReadAllDto) {
    return this.service.markAllRead(userId, dto.institutionId);
  }

  @AnySession()
  @Patch(':uid/read')
  @ApiOperation({ summary: 'Marcar una como leída (404 si no es tuya)' })
  read(@CurrentUser('uid') userId: string, @Param() p: NotificationParamsDto) {
    return this.service.markRead(userId, p.uid);
  }

  @AnySession()
  @Get('preferences')
  @ApiOperation({ summary: 'Correo por categoría' })
  preferences(@CurrentUser('uid') userId: string) {
    return this.service.getPreferences(userId);
  }

  @AnySession()
  @Put('preferences')
  @ApiOperation({ summary: 'Cambiar el correo por categoría' })
  setPreferences(
    @CurrentUser('uid') userId: string,
    @Body() dto: UpdatePreferencesDto,
  ) {
    return this.service.setPreferences(userId, dto.preferences);
  }

  /**
   * Flujo SSE de la persona. Orden que no se invierte: primero se suscribe al
   * bus, después lee lo perdido; al revés se escapa lo que llegue entre las
   * dos cosas. El cliente deduplica por `seq`. Se cierra cuando vence el
   * access token: una sesión revocada deja de recibir en ≤ 15 min y la
   * reconexión pasa por el refresh normal.
   */
  @AnySession()
  @SkipThrottle()
  @Sse('stream')
  @ApiExcludeEndpoint()
  async stream(
    @CurrentUser() user: JwtPayload,
    @Headers('last-event-id') lastEventId?: string,
  ): Promise<Observable<MessageEvent>> {
    const live = new ReplaySubject<NotificationView>();
    const subscription = this.bus.stream(user.uid).subscribe(live);

    try {
      const lastSeq = lastEventId && SEQ.test(lastEventId) ? lastEventId : undefined;
      const [missed, count] = await Promise.all([
        this.service.since(user.uid, lastSeq),
        this.service.unreadCount(user.uid),
      ]);
      const reload = missed.length > MAX_REPLAY;
      const expiresInMs = (user.exp ?? Date.now() / 1000 + 900) * 1000 - Date.now();
      // El bus cierra este stream si la persona abre un sexto.
      const evicted = live.pipe(last(undefined, null));

      return merge(
        of<MessageEvent>({ type: 'sync', data: { unread: count.total, reload } }),
        from(reload ? [] : missed).pipe(map(toEvent)),
        live.pipe(map(toEvent)),
        interval(HEARTBEAT_MS).pipe(map((): MessageEvent => ({ type: 'ping', data: '' }))),
      ).pipe(
        takeUntil(merge(timer(Math.max(expiresInMs, 0)), evicted)),
        finalize(() => subscription.unsubscribe()),
      );
    } catch (error) {
      subscription.unsubscribe();
      throw error;
    }
  }
}

function toEvent(n: NotificationView): MessageEvent {
  return { type: 'notification', id: String(n.seq), data: n };
}
