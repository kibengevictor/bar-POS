import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Config } from '../config.js';
import type { DbContext } from '../db/index.js';
import { AppError } from '../errors.js';
import { hasPermission, type Permission } from '../auth/permissions.js';
import { authenticateToken } from '../auth/service.js';
import { extractBearerToken } from '../auth/tokens.js';
import type { AuthContext } from '../auth/types.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export interface AuthDependencies {
  config: Config;
  db: DbContext['db'];
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest('auth', null);
}

export function createAuthenticate(deps: AuthDependencies): preHandlerHookHandler {
  return async (request) => {
    if (request.auth !== null) {
      return;
    }

    const token = extractBearerToken(request.headers.authorization);
    if (token === null) {
      throw new AppError('UNAUTHENTICATED');
    }

    const auth = await authenticateToken(deps.db, deps.config, token);
    if (auth === null) {
      throw new AppError('UNAUTHENTICATED');
    }

    request.auth = auth;
  };
}

export function requirePermission(permission: Permission): preHandlerHookHandler {
  return async (request) => {
    const auth = mustAuth(request);
    if (!hasPermission(auth.user.role, permission)) {
      throw new AppError('FORBIDDEN');
    }
  };
}

export function mustAuth(request: FastifyRequest): AuthContext {
  if (request.auth === null) {
    throw new AppError('UNAUTHENTICATED');
  }
  return request.auth;
}
