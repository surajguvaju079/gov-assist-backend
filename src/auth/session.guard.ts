import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
export type SessionRequest = Request & {
  user?: { id: string; email: string; name: string | null; role: string };
};
export function cookieToken(request: Request) {
  return request.headers.cookie
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(SESSION_COOKIE + '='))
    ?.slice(SESSION_COOKIE.length + 1);
}
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      request.headers.origin &&
      request.headers.origin !== this.config.get('FRONTEND_URL')
    )
      throw new ForbiddenException('Origin not allowed.');
    request.user = (await this.auth.user(cookieToken(request))) ?? undefined;
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    if (!request.user) throw new UnauthorizedException('Sign in to continue.');
    if (request.user.role !== 'ADMIN')
      throw new ForbiddenException('Administrator access required.');
    return true;
  }
}
