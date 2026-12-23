import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { registerDecorator, ValidationOptions } from 'class-validator';

/** Ajustes de un ítem. El contenido de cada llave lo valida el cliente (§2.4 del plan). */
export type StudyConfig = Record<string, string | number>;

const MAX_KEYS = 12;
const MAX_LENGTH = 40;
const MAX_BYTES = 1024;
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];
// jsonb rechaza NUL y surrogates sueltos: sin esto serían un 500.
const UNSTORABLE = /[\0\p{Surrogate}]/u;

const isText = (v: string) => v.length <= MAX_LENGTH && !UNSTORABLE.test(v);

export function isStudyConfig(value: unknown): value is StudyConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_KEYS &&
    entries.every(
      ([k, v]) =>
        isText(k) &&
        !FORBIDDEN_KEYS.includes(k) &&
        (typeof v === 'string' ? isText(v) : Number.isFinite(v)),
    ) &&
    Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES
  );
}

const MESSAGE =
  'config debe ser un objeto plano de textos o números (máximo 12 llaves y 1 KB)';

/**
 * El mismo chequeo antes del ValidationPipe: Nest borra `__proto__` en
 * silencio y class-transformer responde 500 con una llave `constructor`.
 */
@Injectable()
export class StudyConfigGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { body } = context
      .switchToHttp()
      .getRequest<{ body?: { config?: unknown } }>();
    const config = body?.config;
    if (config !== undefined && !isStudyConfig(config)) {
      throw new BadRequestException(MESSAGE);
    }
    return true;
  }
}

export const IsStudyConfig =
  (options?: ValidationOptions) => (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isStudyConfig',
      target: object.constructor,
      propertyName,
      options: {
        message: MESSAGE,
        ...options,
      },
      validator: { validate: isStudyConfig },
    });

/** sha256 de la config con las llaves ordenadas; "" si está vacía. */
export function configKeyOf(config: StudyConfig): string {
  const keys = Object.keys(config).sort();
  if (keys.length === 0) return '';
  return createHash('sha256')
    .update(JSON.stringify(config, keys))
    .digest('hex');
}
