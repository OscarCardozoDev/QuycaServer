import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { PERMISSION_KEY, type Permission } from 'src/permissions/permissions';
import { typeAllows } from 'src/permissions/effective';

@Injectable()
export class ContextRoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(
      CONTEXT_ROLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required?.length) return true;

    const { contextRole, institution } = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();
    if (!contextRole || !required.includes(contextRole)) {
      throw new ForbiddenException('Insufficient role for this institution');
    }

    const permission = this.reflector.getAllAndOverride<Permission>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (permission && !typeAllows(permission, institution?.type)) {
      throw new ForbiddenException(
        'This institution type does not offer this function',
      );
    }
    return true;
  }
}
