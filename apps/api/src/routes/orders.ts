import {
  cancelOrderSchema,
  mergeOrdersSchema,
  moveOrderSchema,
  openOrdersQuerySchema,
  orderLookupQuerySchema,
  refundOrderSchema,
  splitOrderSchema,
  syncOrderSchema,
  voidOrderLineSchema,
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
  cancelOrder,
  findOrderByReceipt,
  mergeOrders,
  moveOrder,
  getOrder,
  listOpenOrders,
  refundOrder,
  splitOrder,
  syncOrder,
  voidOrderLine,
} from '../orders/service.js';

const idParamsSchema = z.object({ id: z.uuid() });
const lineParamsSchema = z.object({ id: z.uuid(), lineId: z.uuid() });

export function registerOrderRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);

  app.post(
    '/orders/sync',
    { preHandler: [authenticate, requirePermission('orders:create')] },
    async (request, reply) => {
      const input = syncOrderSchema.parse(request.body);
      const order = await syncOrder(deps.db, mustAuth(request).user, input);
      return reply.status(200).send({ order });
    },
  );

  app.get(
    '/orders/open',
    { preHandler: [authenticate, requirePermission('orders:read')] },
    async (request) => {
      const query = openOrdersQuerySchema.parse(request.query);
      return { orders: await listOpenOrders(deps.db, mustAuth(request).user.businessId, query) };
    },
  );

  app.get(
    '/orders/lookup',
    { preHandler: [authenticate, requirePermission('orders:read')] },
    async (request) => {
      const query = orderLookupQuerySchema.parse(request.query);
      return {
        order: await findOrderByReceipt(
          deps.db,
          mustAuth(request).user.businessId,
          query.receipt_no,
        ),
      };
    },
  );

  app.get(
    '/orders/:id',
    { preHandler: [authenticate, requirePermission('orders:read')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      return { order: await getOrder(deps.db, mustAuth(request).user.businessId, id) };
    },
  );

  app.post(
    '/orders/:id/cancel',
    { preHandler: [authenticate, requirePermission('orders:cancel')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = cancelOrderSchema.parse(request.body);
      return { order: await cancelOrder(deps.db, mustAuth(request).user, id, input) };
    },
  );

  app.post(
    '/orders/:id/lines/:lineId/void',
    { preHandler: [authenticate, requirePermission('orders:void:request')] },
    async (request) => {
      const { id, lineId } = lineParamsSchema.parse(request.params);
      const input = voidOrderLineSchema.parse(request.body);
      return {
        order: await voidOrderLine(deps.db, deps.config, mustAuth(request).user, id, lineId, input),
      };
    },
  );

  app.post(
    '/orders/:id/move',
    { preHandler: [authenticate, requirePermission('orders:move')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = moveOrderSchema.parse(request.body);
      return { order: await moveOrder(deps.db, mustAuth(request).user, id, input) };
    },
  );

  app.post(
    '/orders/:id/merge',
    { preHandler: [authenticate, requirePermission('orders:move')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = mergeOrdersSchema.parse(request.body);
      return { order: await mergeOrders(deps.db, mustAuth(request).user, id, input) };
    },
  );

  app.post(
    '/orders/:id/split',
    { preHandler: [authenticate, requirePermission('orders:move')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = splitOrderSchema.parse(request.body);
      return splitOrder(deps.db, mustAuth(request).user, id, input);
    },
  );

  app.post(
    '/orders/:id/refund',
    { preHandler: [authenticate, requirePermission('refund:create')] },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const input = refundOrderSchema.parse(request.body);
      return { order: await refundOrder(deps.db, mustAuth(request).user, id, input) };
    },
  );
}
