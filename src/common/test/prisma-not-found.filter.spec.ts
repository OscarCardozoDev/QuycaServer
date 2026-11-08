import { ArgumentsHost, NotFoundException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaNotFoundFilter } from 'src/common/prisma-not-found.filter';

const err = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('x', {
    code,
    clientVersion: 'test',
  });

describe('PrismaNotFoundFilter', () => {
  const host = {} as ArgumentsHost;
  let parent: jest.SpyInstance;
  beforeEach(() => {
    parent = jest
      .spyOn(BaseExceptionFilter.prototype, 'catch')
      .mockImplementation(() => undefined);
  });
  afterEach(() => parent.mockRestore());

  it('P2025 (fila inexistente o de otra institución) sale como 404', () => {
    new PrismaNotFoundFilter().catch(err('P2025'), host);
    expect(parent.mock.calls[0][0]).toBeInstanceOf(NotFoundException);
  });

  it('cualquier otro código sigue su camino', () => {
    const e = err('P2002');
    new PrismaNotFoundFilter().catch(e, host);
    expect(parent.mock.calls[0][0]).toBe(e);
  });
});
