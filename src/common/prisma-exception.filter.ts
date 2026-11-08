import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from 'src/generated/prisma/client';

/** Cómo se nombra cada campo único en el mensaje al usuario. */
const FIELD_LABELS: Record<string, string> = {
  mail: 'correo',
  username: 'nombre de usuario',
  slug: 'identificador',
  name: 'nombre',
};

/**
 * Los dos errores de Prisma que son culpa del pedido, no del servidor. Sin este
 * filtro salían como 500:
 *   - P2025, `update` o `delete` sobre una fila que no existe. Con la extensión
 *     de tenant también pasa con la fila de otra institución, porque el `where`
 *     lleva su `institutionId`: 404 (AB#551).
 *   - P2002, un valor único repetido (correo, usuario, slug): 409 que nombra el
 *     campo (AB#172, AB#217, AB#270).
 *   - P2023, un identificador mal formado contra una columna uuid: 400 (AB#275).
 *     Las rutas públicas además validan con `ParseUUIDPipe`; las de subida no,
 *     porque el archivo ya está en disco cuando corre el pipe y su limpieza vive
 *     en el servicio.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter extends BaseExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    if (exception.code === 'P2025') {
      return super.catch(new NotFoundException('El recurso no existe'), host);
    }
    if (exception.code === 'P2002') {
      const field = uniqueFields(exception)[0];
      const label = field ? (FIELD_LABELS[field] ?? field) : null;
      return super.catch(
        new ConflictException(
          label
            ? `Ya existe una cuenta o registro con ese ${label}`
            : 'Ese valor ya está en uso',
        ),
        host,
      );
    }
    if (exception.code === 'P2023') {
      return super.catch(new BadRequestException('Identificador inválido'), host);
    }
    return super.catch(exception, host);
  }
}

/**
 * Los campos del índice violado. Con el adaptador de pg, Prisma los deja en
 * `meta.driverAdapterError`; sin adaptador, en `meta.target`. El mensaje los
 * trae siempre: "Unique constraint failed on the fields: (`mail`)".
 */
export function uniqueFields(
  e: Prisma.PrismaClientKnownRequestError,
): string[] {
  const target = (e.meta as { target?: unknown } | undefined)?.target;
  if (Array.isArray(target)) return target.map(String);
  const match = /fields: \(([^)]*)\)/.exec(e.message);
  return match
    ? match[1].split(',').map((f) => f.trim().replace(/`/g, ''))
    : [];
}
