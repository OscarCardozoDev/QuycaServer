import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from 'src/generated/prisma/client';
import {
  PrismaExceptionFilter,
  uniqueFields,
} from 'src/common/prisma-exception.filter';

const err = (code: string, message = 'x', meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: 'test',
    meta,
  });

describe('PrismaExceptionFilter', () => {
  const host = {} as ArgumentsHost;
  let parent: jest.SpyInstance;
  beforeEach(() => {
    parent = jest
      .spyOn(BaseExceptionFilter.prototype, 'catch')
      .mockImplementation(() => undefined);
  });
  afterEach(() => parent.mockRestore());

  it('P2025 (fila inexistente o de otra institución) sale como 404', () => {
    new PrismaExceptionFilter().catch(err('P2025'), host);
    expect(parent.mock.calls[0][0]).toBeInstanceOf(NotFoundException);
  });

  it('P2002 sale como 409 y nombra el campo (AB#217)', () => {
    new PrismaExceptionFilter().catch(
      err('P2002', 'Unique constraint failed on the fields: (`mail`)'),
      host,
    );
    const sent = parent.mock.calls[0][0] as ConflictException;
    expect(sent).toBeInstanceOf(ConflictException);
    expect(sent.message).toContain('correo');
  });

  it('P2023 (uid mal formado) sale como 400 (AB#275)', () => {
    new PrismaExceptionFilter().catch(err('P2023'), host);
    expect(parent.mock.calls[0][0]).toBeInstanceOf(BadRequestException);
  });

  it('cualquier otro código sigue su camino', () => {
    const e = err('P2003');
    new PrismaExceptionFilter().catch(e, host);
    expect(parent.mock.calls[0][0]).toBe(e);
  });

  it('lee los campos de meta.target o del mensaje', () => {
    expect(uniqueFields(err('P2002', 'x', { target: ['username'] }))).toEqual([
      'username',
    ]);
    expect(
      uniqueFields(
        err('P2002', 'Unique constraint failed on the fields: (`slug`)'),
      ),
    ).toEqual(['slug']);
    expect(uniqueFields(err('P2002', 'sin campos'))).toEqual([]);
  });
});
