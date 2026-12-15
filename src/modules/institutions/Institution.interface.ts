import type { InstitutionType } from 'src/generated/prisma/client';
import type { InvitableRole } from 'src/permissions/permissions';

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
