import { tenantStorage } from 'src/tenant/tenant-context';
import { buildScopedArgs } from 'src/tenant/tenant.extension';

/**
 * Base en memoria para probar aislamiento de verdad: el `where` que arma el
 * service pasa por `buildScopedArgs` (lo mismo que inyecta la extensión de
 * tenant) y recién entonces se evalúa contra las filas. Si el service
 * escribiera mal su filtro, o un `runWithoutTenant` lo saltara, las filas de
 * otra institución aparecerían en el resultado.
 */
export interface FakeProduct {
  uid: string;
  name: string;
  institutionId: string;
  groupId: string;
  status: string;
  isActive: boolean;
  hiddenAt: Date | null;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  authors: { userId: string }[];
}

export interface FakeGroup {
  uid: string;
  name: string;
  institutionId: string;
  profesorId: string;
  isActive: boolean;
}

type Where = Record<string, any>;

function matchField(value: any, cond: any): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    return value === cond;
  }
  if ('in' in cond) return cond.in.includes(value);
  if ('not' in cond) return value !== cond.not;
  return false;
}

export function createFakeDb(products: FakeProduct[], groups: FakeGroup[]) {
  const groupOf = (p: FakeProduct) => groups.find((g) => g.uid === p.groupId)!;

  function matches(p: FakeProduct, where: Where): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (key === 'AND') return (cond as Where[]).every((w) => matches(p, w));
      if (key === 'group') return matchGroup(groupOf(p), cond);
      if (key === 'authors') {
        if (cond.none) return !p.authors.some((a) => matchField(a.userId, cond.none.userId));
        if (cond.some) return p.authors.some((a) => matchField(a.userId, cond.some.userId));
        throw new Error('authors: filtro no soportado por el fake');
      }
      return matchField((p as any)[key], cond);
    });
  }

  function matchGroup(g: FakeGroup, where: Where): boolean {
    return Object.entries(where).every(([k, c]) => matchField((g as any)[k], c));
  }

  function scoped(op: string, args: any) {
    const store = tenantStorage.getStore();
    if (!store || store.bypass) return args; // sin tenant: nada filtra
    return buildScopedArgs(op, args, store.institutionId!, 'Products');
  }

  const calls: { op: string; args: any }[] = [];

  const db = {
    products: {
      findMany: jest.fn((raw: any) => {
        const args = scoped('findMany', raw);
        calls.push({ op: 'findMany', args: raw });
        let rows = products.filter((p) => matches(p, args.where ?? {}));
        const order: any[] = [].concat(raw.orderBy ?? []);
        rows = [...rows].sort((a, b) => {
          for (const o of order) {
            const [field, dir] = Object.entries(o)[0] as [string, any];
            const sort = typeof dir === 'string' ? dir : dir.sort;
            const nullsLast = typeof dir === 'object' && dir.nulls === 'last';
            const av = (a as any)[field];
            const bv = (b as any)[field];
            if (av == null || bv == null) {
              if (av == null && bv == null) continue;
              const aFirst = nullsLast ? av != null : av == null;
              return aFirst ? -1 : 1;
            }
            if (av.getTime() === bv.getTime()) continue;
            return (av < bv ? -1 : 1) * (sort === 'asc' ? 1 : -1);
          }
          return 0;
        });
        return Promise.resolve(raw.take ? rows.slice(0, raw.take) : rows);
      }),
      groupBy: jest.fn((raw: any) => {
        const args = scoped('groupBy', raw);
        calls.push({ op: 'groupBy', args: raw });
        const counts = new Map<string, number>();
        products
          .filter((p) => matches(p, args.where ?? {}))
          .forEach((p) => counts.set(p.groupId, (counts.get(p.groupId) ?? 0) + 1));
        return Promise.resolve(
          [...counts].map(([groupId, n]) => ({ groupId, _count: { _all: n } })),
        );
      }),
    },
    groups: {
      findMany: jest.fn((raw: any) => {
        const store = tenantStorage.getStore();
        return Promise.resolve(
          groups.filter(
            (g) =>
              raw.where.uid.in.includes(g.uid) &&
              (!store || store.bypass || g.institutionId === store.institutionId),
          ),
        );
      }),
    },
  };

  return { db, calls };
}
