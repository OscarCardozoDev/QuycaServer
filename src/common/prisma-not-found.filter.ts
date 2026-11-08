import { ArgumentsHost, Catch, NotFoundException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from 'src/generated/prisma/client';

/**
 * `update` o `delete` sobre una fila que no existe lanza P2025. Con la
 * extensión de tenant eso también pasa con la fila de otra institución, porque
 * el `where` lleva su `institutionId`. Sin este filtro salía 500; es un 404.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaNotFoundFilter extends BaseExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    if (exception.code === 'P2025') {
      return super.catch(new NotFoundException('El recurso no existe'), host);
    }
    return super.catch(exception, host);
  }
}
