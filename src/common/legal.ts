import { LegalDocument } from 'src/generated/prisma/client';

/**
 * Versión vigente de cada documento legal: el mes de "Última actualización" de
 * `/terms`. Se sube cada vez que cambie ese texto. La pone el servidor, nunca
 * el cliente. Ver documentacion/Decisiones/Aceptacion-de-Terminos.md.
 */
export const LEGAL_VERSIONS: Record<LegalDocument, string> = {
  TERMS: '2026-09',
  PRIVACY: '2026-09',
};

/** Las filas que prueban la aceptación de una cuenta nueva, una por documento. */
export const legalAcceptancesOf = (credentialUid: string) =>
  Object.values(LegalDocument).map((document) => ({
    credentialUid,
    document,
    version: LEGAL_VERSIONS[document],
  }));
