import type { InstitutionType } from 'src/generated/prisma/client';
import type { InvitableRole } from 'src/permissions/permissions';
import type { MemberRole } from './Institution.dto';

export interface CreateInvitationUseCase {
  institutionId: string;
  institutionType: InstitutionType;
  contextRole: string;
  toEmail: string;
  targetRole: InvitableRole;
}

export interface RespondInvitationUseCase {
  token: string;
  userId: string;
  accept: boolean;
}

export interface ChangeMemberRoleUseCase {
  institutionId: string;
  institutionType: InstitutionType;
  userId: string;
  role: MemberRole;
}

export interface TransferDirectorUseCase {
  institutionId: string;
  /** El director que traspasa: lo pone el AuthGuard. */
  directorId: string;
  userId: string;
}
