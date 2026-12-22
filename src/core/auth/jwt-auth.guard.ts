import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { DatabaseService } from '../database/database.service.js';
import { AppException, ErrorCode } from '../errors/app.exception.js';
import { AccessTokenService } from './access-token.service.js';
import { IS_PUBLIC } from './auth.decorators.js';

/** Global guard: every route needs a valid access token unless marked @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AccessTokenService,
    private readonly database: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const token = /^Bearer\s+(\S+)$/i.exec(
      request.headers.authorization ?? '',
    )?.[1];
    if (!token) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.AUTH_REQUIRED,
        'Sign in to continue.',
      );
    }
    try {
      request.user = await this.tokens.verify(token);
    } catch {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.AUTH_INVALID_TOKEN,
        'Your session has expired. Please sign in again.',
      );
    }
    // A valid signature is not enough: a token stops working at once when its person was suspended or closed,
    // or when its session was ended (sign-out, password reset, "sign out everywhere", reuse of a refresh token).
    // A Super Admin's support-view token is the admin's own and is not tied to the person's session.
    if (!request.user.supportViewBy) {
      const { id, sessionId } = request.user;
      const [row] = await this.database.db.execute<{
        status: string;
        ended: boolean;
      }>(sql`
        select u.status::text as status,
               exists (select 1 from sessions s where s.family_id = ${sessionId}::uuid and s.revoked_at is not null) as ended
        from users u where u.id = ${id}::uuid`);
      if (!row || row.status !== 'active' || row.ended) {
        throw new AppException(
          HttpStatus.UNAUTHORIZED,
          ErrorCode.AUTH_SESSION_EXPIRED,
          'Your session has ended. Please sign in again.',
        );
      }
    }
    return true;
  }
}
