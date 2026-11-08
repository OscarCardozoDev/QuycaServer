import type { Prisma } from 'src/generated/prisma/client';

/**
 * Las columnas y relaciones que trae toda lectura de un usuario.
 *
 * El `as const` es lo que permite derivar el tipo del `select` en vez de
 * escribirlo a mano: sacar un campo de acá rompe el build donde se usaba.
 */
export const USER_SELECT = {
  uid: true,
  name: true,
  lastName: true,
  username: true,
  description: true,
  gender: true,
  telNumber: true,
  isActive: true,
  userTypeId: true,
  photoId: true,
  roleId: true,
  roleData: true,
  userType: { select: { uid: true, name: true } },
  photo: { select: { uid: true, url: true } },
  role: { select: { uid: true, name: true, slug: true } },
  groups: { select: { group: { select: { uid: true, name: true } } } },
} as const;

/**
 * Lo que cualquier sesión puede ver de otra persona: lo mismo que su perfil
 * público. Sin teléfono, género, datos de rol ni grupos (AB#264).
 */
export const USER_PUBLIC_SELECT = {
  uid: true,
  name: true,
  lastName: true,
  username: true,
  description: true,
  photoId: true,
  photo: { select: { uid: true, url: true } },
} as const;

export type UserPublicRow = Prisma.UsersGetPayload<{
  select: typeof USER_PUBLIC_SELECT;
}>;

/**
 * Un usuario con sus relaciones básicas. Lo que devuelve `getUser` a la propia
 * persona y al director de una institución que compartan.
 *
 * Reemplaza a la vieja interfaz `UserWithRelations`, que tenía **todas** las
 * relaciones `?` y `| null` — no porque los datos lo fueran, sino porque un
 * mismo nombre servía a varios `select` distintos. El tipo no garantizaba nada
 * y obligaba a chequear en runtime lo que la query ya aseguraba.
 */
export type UserRow = Prisma.UsersGetPayload<{ select: typeof USER_SELECT }>;

/**
 * El mismo usuario más su membresía **en una institución concreta**.
 *
 * Es lo único que distingue a un profesor invitado de un artista autodidacta:
 * el rol no vive en `Users` (una persona puede ser profesor en una institución
 * y estudiante en otra), vive en `UserInstitution.contextRole`.
 */
export const USER_WITH_MEMBERSHIP_SELECT = {
  ...USER_SELECT,
  userInstitutions: { select: { contextRole: true, joinedAt: true } },
} as const;

export type UserWithMembership = Prisma.UsersGetPayload<{
  select: typeof USER_WITH_MEMBERSHIP_SELECT;
}>;

/** Un miembro con el estado de su membresía (`GET /user/members`, AB#268). */
export const USER_WITH_MEMBERSHIP_STATUS_SELECT = {
  ...USER_SELECT,
  userInstitutions: { select: { contextRole: true, joinedAt: true, isActive: true } },
} as const;

export type UserWithMembershipStatus = Prisma.UsersGetPayload<{
  select: typeof USER_WITH_MEMBERSHIP_STATUS_SELECT;
}>;

/**
 * Lo que devuelven las escrituras.
 *
 * `photo` es opcional a propósito y no se deriva: hay tres caminos que
 * devuelven solo `{ uid }` y uno que además devuelve la foto recién creada.
 * Forzar `photo` a obligatorio rompía esos tres — el compilador lo marcó.
 */
export type UserUidResult = Prisma.UsersGetPayload<{ select: { uid: true } }> & {
  photo?: { uid: string } | null;
};

/**
 * Perfil público del autor — `GET /user/author/:uid`.
 *
 * NO se deriva de un `select`: `getInfoAuthor` **aplana** el puente
 * `UsersGroups`, así que la forma que sale del service no es la que devuelve la
 * query. Solo lo público de un grupo cerrado — nunca la lista de estudiantes.
 */
export interface AuthorInfo {
  uid: string;
  name: string;
  lastName: string;
  username: string;
  description?: string | null;
  photoId?: string | null;
  photo?: { uid: string; url?: string } | null;
  groups: {
    uid: string;
    name: string;
    description: string | null;
    coverPhoto: { url: string } | null;
    groupCategory: { name: string; slug: string } | null;
    institution: { name: string; slug: string };
  }[];
}

/**
 * Alta del perfil de un estudiante.
 *
 * Se queda escrita a mano: `uid` lo pone el guard (es el de `Credentials`, no
 * lo manda el cliente) y `photo` es un archivo en base64 que no es columna de
 * ninguna tabla — entra al pipeline de `photosManagement`.
 */
export interface CreateStudentUseCase {
  uid: string;
  user: {
    name: string;
    lastName: string;
    username: string;
    description?: string;
    gender: string;
    telNumber: string;
    roleData: unknown;
  };
  photo?: { base64: string; name: string; folder: string };
}
