import { createUserSchema, updateUserSchema } from '@barpos/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createAuthenticate,
  mustAuth,
  requirePermission,
  type AuthDependencies,
} from '../plugins/auth.js';
import { createUser, getUser, listUsers, updateUser } from '../users/service.js';

const idParamsSchema = z.object({ id: z.uuid() });

export function registerUserRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const ownerOnly = [createAuthenticate(deps), requirePermission('users:manage')];

  app.get('/users', { preHandler: ownerOnly }, async (request) => ({
    users: await listUsers(deps.db, mustAuth(request).user.businessId),
  }));

  app.post('/users', { preHandler: ownerOnly }, async (request, reply) => {
    const input = createUserSchema.parse(request.body);
    const user = await createUser(deps.db, mustAuth(request).user, input);
    return reply.status(201).send({ user });
  });

  app.get('/users/:id', { preHandler: ownerOnly }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const user = await getUser(deps.db, mustAuth(request).user.businessId, id);
    return { user };
  });

  app.patch('/users/:id', { preHandler: ownerOnly }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateUserSchema.parse(request.body);
    const user = await updateUser(deps.db, mustAuth(request).user, id, input);
    return { user };
  });
}
