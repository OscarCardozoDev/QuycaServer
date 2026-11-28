/* =========================
 * CASOS DE USO
 * ========================= */

export interface CreateGroupUseCase {
  name: string;
  profesorId?: string;
  institutionId: string;
  categoryId: string;
  users?: string[];
  description?: string;
  rules?: string;
  coverPhotoId?: string;
  /**
   * Tope de grupos del plan de la institución. `null` = sin límite, y así
   * queda: el plan `empirico` es el de quyca-platform, ponerle tope sería un
   * tope global de la plataforma.
   */
  maxGroups: number | null;
}

export interface UpdateGroupUseCase {
  groupId: string;
  institutionId: string;
  uid: string;
  contextRole: string;
  data: {
    name?: string;
    description?: string;
    rules?: string;
    coverPhotoId?: string;
  };
}

export interface ChangeProfesorUseCase {
  groupId: string;
  newProfesorId: string;
  institutionId: string;
  /** Quien hace el cambio, del JWT. */
  actorId: string;
}

export interface AddStudentToGroupsUseCase {
  userId: string;
  groupIds: string[];
  institutionId: string;
  /** Quien agrega a otra persona: tiene que poder editar cada grupo (AB#543). */
  addedBy?: { uid: string; contextRole: string };
}

export interface AddStudentToGroupUseCase {
  groupId: string;
  userId: string;
}

export interface UpdateStudentsByGroupUseCase {
  groupId: string;
  users: string[];
  institutionId: string;
  uid: string;
  contextRole: string;
}

export interface DeleteStudentByGroupUseCase {
  groupId: string;
  userId: string;
  uid: string;
  contextRole: string;
}
