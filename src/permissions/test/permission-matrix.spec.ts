import 'reflect-metadata';
import { readdirSync } from 'fs';
import { join as pathJoin } from 'path';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';
import { CROSS_TENANT_KEY } from 'src/decorators/cross-tenant.decorator';
import { FEATURE_KEY } from 'src/decorators/feature.decorator';
import { HealthController } from 'src/health/Health.controller';
import { AuthController } from 'src/modules/auth/Auth.controller';
import { BookController } from 'src/modules/book-reviews/Book.controller';
import { BookReviewController } from 'src/modules/book-reviews/BookReview.controller';
import { CategoriesController } from 'src/modules/categories/Categories.controller';
import { ClassesController } from 'src/modules/classes/Classes.controller';
import { EventController } from 'src/modules/events/Event.controller';
import { GroupController } from 'src/modules/groups/Group.controller';
import { InstitutionController } from 'src/modules/institutions/Institution.controller';
import { PlansController } from 'src/modules/institutions/Plans.controller';
import { ChapterController } from 'src/modules/lessons/Chapter.controller';
import { LessonController } from 'src/modules/lessons/Lesson.controller';
import { IdeaController } from 'src/modules/lessons/Idea.controller';
import { StudyController } from 'src/modules/lessons/Study.controller';
import { PhotosController } from 'src/modules/photos/Photos.controller';
import { ProductController } from 'src/modules/products/Product.controller';
import { TrackController } from 'src/modules/products/Track.controller';
import { RolesController } from 'src/modules/roles/Roles.controller';
import { ScheduleController } from 'src/modules/schedule/Schedule.controller';
import { StylesController } from 'src/modules/styles/Styles.controller';
import { VenueController } from 'src/modules/venues/Venue.controller';
import { MeVenueBookingsController } from 'src/modules/venues/MeVenueBookings.controller';
import { UserController } from 'src/modules/user/User.controller';
import { PlatformController } from 'src/modules/platform/Platform.controller';
import { NotificationsController } from 'src/modules/notifications/notifications.controller';
import { PendingController } from 'src/modules/pending/Pending.controller';
import { PlaceController } from 'src/modules/places/Place.controller';
import { AuditController } from 'src/modules/audit/Audit.controller';
import { AuditPlatformController } from 'src/modules/audit/Audit.platform.controller';
import { ACCESS_KEY, PERMISSION_KEY, PLATFORM_PERMISSION_KEY } from 'src/permissions/permissions';
import { FEATURE_LABELS, UNGATED_FEATURES } from 'src/modules/institutions/plan-features';

/**
 * Matriz congelada de quién puede llamar a cada ruta (F2.0 de
 * documentacion/Raw/Planes/2026-11-06-roles-y-permisos.md).
 *
 * Lee los metadatos que dejan los decoradores —guards, `@RequireContextRole`,
 * `@Roles`, `@AllowCrossTenant`, `@RequireFeature`— y los compara contra el
 * snapshot. El refactor a permisos de F2.1 tiene que reproducirla exacta; un
 * cambio de permiso a propósito (F2.3, F2.4) se ve como diff del snapshot y se
 * acepta con `jest -u`. Las comparaciones de rol dentro de los servicios no
 * aparecen acá: las cubre el catálogo de Decisiones/Permisos.md.
 */
const CONTROLLERS = [
  HealthController, AuthController, BookController, BookReviewController, CategoriesController,
  ClassesController, EventController, GroupController, InstitutionController, PlansController,
  ChapterController, LessonController, PhotosController, ProductController, TrackController,
  RolesController, ScheduleController, StylesController, UserController, PlatformController,
  NotificationsController, IdeaController, StudyController, VenueController, MeVenueBookingsController,
  PendingController, PlaceController, AuditController, AuditPlatformController,
];

const meta = <T>(key: string, target: object): T | undefined => Reflect.getMetadata(key, target);
const names = (guards: unknown[] = []) => guards.map((g) => (g as { name: string }).name);
const join = (...parts: (string | undefined)[]) =>
  '/' + parts.flatMap((p) => (p ?? '').split('/')).filter(Boolean).join('/');

interface Route {
  guards: string[];
  contextRoles: string[];
  platformPermission: string | null;
  crossTenant: boolean;
  feature: string | null;
}

/** Lo que el spec de denegar por defecto revisa, fuera del snapshot. */
const access: Record<string, { permission?: string; access?: string }> = {};

function routes() {
  const rows: Record<string, Route> = {};
  for (const ctrl of CONTROLLERS) {
    const base = meta<string>(PATH_METADATA, ctrl);
    const classGuards = names(meta(GUARDS_METADATA, ctrl));
    const classRoles = meta<string[]>(CONTEXT_ROLE_KEY, ctrl);
    const classPermission = meta<string>(PERMISSION_KEY, ctrl);
    for (const key of Object.getOwnPropertyNames(ctrl.prototype)) {
      const handler = ctrl.prototype[key];
      const method = meta<RequestMethod>(METHOD_METADATA, handler);
      if (key === 'constructor' || method === undefined) continue;
      const route = `${RequestMethod[method]} ${join(base, meta<string>(PATH_METADATA, handler))}`;
      rows[route] = {
        guards: [...classGuards, ...names(meta(GUARDS_METADATA, handler))],
        contextRoles: [...(meta<string[]>(CONTEXT_ROLE_KEY, handler) ?? classRoles ?? [])].sort(),
        platformPermission: (meta<string[]>(PLATFORM_PERMISSION_KEY, handler) ?? []).join(' | ') || null,
        crossTenant: meta<boolean>(CROSS_TENANT_KEY, handler) ?? false,
        feature: meta<string>(FEATURE_KEY, handler) ?? null,
      };
      access[route] = {
        permission: meta<string>(PERMISSION_KEY, handler) ?? classPermission,
        access: meta<string>(ACCESS_KEY, handler),
      };
    }
  }
  return Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.localeCompare(b)));
}

describe('matriz de permisos por ruta (F2.0)', () => {
  it('coincide con la matriz congelada', () => {
    expect(routes()).toMatchSnapshot();
  });

  it('cubre todos los controladores', () => {
    // Un controlador nuevo que no se suma a CONTROLLERS dejaría sus rutas fuera
    // de la matriz en silencio.
    const files = (readdirSync(pathJoin(__dirname, '../..'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.controller.ts') && !f.includes('test'));
    expect(files).toHaveLength(CONTROLLERS.length);
  });

  // Cada función del plan se exige en algún endpoint o declara por qué no
  //. Una función nueva sin ninguna de las dos es una promesa
  // comercial que nadie cumple.
  it('toda función del plan tiene su @RequireFeature o su porqué', () => {
    const gated = new Set(Object.values(routes()).map((r) => r.feature).filter(Boolean));
    const missing = Object.keys(FEATURE_LABELS).filter((f) => !gated.has(f) && !(f in UNGATED_FEATURES));
    const both = Object.keys(UNGATED_FEATURES).filter((f) => gated.has(f));
    expect({ missing, both }).toEqual({ missing: [], both: [] });
  });

  it('toda ruta con @RequireFeature corre FeatureGuard', () => {
    const problems = Object.entries(routes())
      .filter(([, r]) => r.feature && !r.guards.includes('FeatureGuard'))
      .map(([route]) => route);
    expect(problems).toEqual([]);
  });

  // Denegar por defecto (documentacion/Decisiones/Permisos.md): toda ruta declara
  // quién la usa, y lo que declara tiene que coincidir con sus guards.
  it('ninguna ruta queda sin declarar quién la usa', () => {
    const rows = routes();
    const problems = Object.entries(rows).flatMap(([route, r]) => {
      const { permission, access: kind } = access[route];
      const has = (g: string) => r.guards.includes(g);
      if (permission) {
        return has('ContextRoleGuard') && has('TenantGuard') ? [] : [`${route}: permiso sin ContextRoleGuard o TenantGuard`];
      }
      if (r.platformPermission) {
        return has('AuthGuard') && has('PlatformPermissionGuard') ? [] : [`${route}: permiso de plataforma sin AuthGuard o PlatformPermissionGuard`];
      }
      if (kind === 'public') return has('AuthGuard') ? [`${route}: @Public con AuthGuard`] : [];
      if (kind === 'session') return has('AuthGuard') && !has('TenantGuard') ? [] : [`${route}: @AnySession con guards que no coinciden`];
      if (kind === 'member') return has('TenantGuard') ? [] : [`${route}: @AnyMember sin TenantGuard`];
      return [`${route}: sin @RequirePermission, @Public, @AnySession ni @AnyMember`];
    });
    expect(problems).toEqual([]);
  });
});
