export interface CreateInvitationUseCase {
  institutionId: string;
  toEmail: string;
  targetRole: 'institutional' | 'student';
}

export interface RespondInvitationUseCase {
  token: string;
  userId: string;
  accept: boolean;
}
