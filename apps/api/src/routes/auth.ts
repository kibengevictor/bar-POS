import { loginSchema, pinLoginSchema } from '@barpos/shared';
import type { FastifyInstance } from 'fastify';
import { loginWithPassword, loginWithPin, logout } from '../auth/service.js';
import { toSessionUser } from '../auth/types.js';
import { createAuthenticate, mustAuth, type AuthDependencies } from '../plugins/auth.js';

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);

  app.post('/auth/login', async (request) => {
    const input = loginSchema.parse(request.body);
    return loginWithPassword(deps.db, deps.config, input);
  });

  app.post('/auth/pin-login', async (request) => {
    const input = pinLoginSchema.parse(request.body);
    return loginWithPin(deps.db, deps.config, input);
  });

  app.post('/auth/logout', { preHandler: authenticate }, async (request, reply) => {
    await logout(deps.db, mustAuth(request));
    return reply.status(204).send();
  });

  app.get('/me', { preHandler: authenticate }, async (request) => ({
    user: toSessionUser(mustAuth(request).user),
  }));
}
