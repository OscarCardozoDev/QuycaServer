/** Contexto del guard: quién, con qué rol y en qué tipo de institución. */
export interface PendingCountsInput {
  uid: string;
  contextRole: string;
  institutionType: string | null | undefined;
}
