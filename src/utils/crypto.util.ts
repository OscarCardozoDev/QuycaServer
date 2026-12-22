import * as bcrypt from 'bcryptjs';

export async function hashText(text: string): Promise<string> {
  try {
    const saltRounds = 12;

    const hash = await bcrypt.hash(text, saltRounds);

    return hash;
  } catch (error) {
    console.error('bcrypt error:', error);
    throw error;
  }
}

/**
 * Hash con el mismo costo que `hashText` de un valor que nadie conoce: se
 * compara contra él cuando la cuenta no existe, para tardar lo mismo.
 */
export const DUMMY_HASH =
  '$2b$12$JqNdfU06f3kRhZ3AiTL4EOVSsC7D6gQ6VcgzFW.jFTWYah3CuTydi';

export async function verifyText(text: string, hash: string): Promise<boolean> {
  try {
    const isMatch = await bcrypt.compare(text, hash);

    return isMatch;
  } catch (error) {
    console.error('bcrypt error:', error);
    throw error;
  }
}
