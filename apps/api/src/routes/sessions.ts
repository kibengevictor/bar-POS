import {
  cashMovementSchema,
  closeSessionSchema,
  currentSessionQuerySchema,
  openSessionSchema,
} from '@barpos/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createAuthenticate,
  mustAuth,
  requirePermission,
  type AuthDependencies,
} from '../plugins/auth.js';
import {
  addCashMovement,
  closeSession,
  getClosePreview,
  getCurrentSession,
  getSessionReport,
  listRegisters,
  openSession,
} from '../sessions/service.js';

const idParamsSchema = z.object({ id: z.uuid() });

export function registerSessionRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);

  app.get('/registers', { preHandler: authenticate }, async (request) => ({
    registers: await listRegisters(deps.db, mustAuth(request).user.businessId),
  }));

  app.post(
    '/sessions',
    { preHandler: [authenticate, requirePermission('session:open')] },
    async (request, reply) => {
      const input = openSessionSchema.parse(request.body);
      const session = await openSession(deps.db, mustAuth(request).user, input);
      return reply.status(201).send({ session });
    },
  );

  app.get('/sessions/current', { preHandler: authenticate }, async (request) => {
    const query = currentSessionQuerySchema.parse(request.query);
    const session = await getCurrentSession(
      deps.db,
      mustAuth(request).user.businessId,
      query.register_id,
    );
    return { session };
  });

  app.post(
    '/sessions/:id/close-preview',
    { preHandler: [authenticate, requirePermission('session:close:own')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      return getClosePreview(deps.db, mustAuth(request).user, id);
    },
  );

  app.post(
    '/sessions/:id/close',
    { preHandler: [authenticate, requirePermission('session:close:own')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = closeSessionSchema.parse(request.body);
      return closeSession(deps.db, mustAuth(request).user, id, input, deps.config.cashDiffAlertUgx);
    },
  );

  app.get(
    '/sessions/:id/report',
    { preHandler: [authenticate, requirePermission('session:report:own')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      return { report: await getSessionReport(deps.db, mustAuth(request).user, id) };
    },
  );

  app.post(
    '/sessions/:id/cash-movements',
    { preHandler: [authenticate, requirePermission('cash:move')] },
    async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = cashMovementSchema.parse(request.body);
      const movement = await addCashMovement(deps.db, mustAuth(request).user, id, input);
      return reply.status(201).send({ movement });
    },
  );
}
