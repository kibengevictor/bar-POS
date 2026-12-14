import {
  createStockItemSchema,
  stockMovementInputSchema,
  stockMovementsQuerySchema,
  updateRecipeSchema,
  updateStockItemSchema,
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
  createStockItem,
  getProductRecipe,
  listStockItems,
  listStockMovements,
  recordStockMovement,
  updateProductRecipe,
  updateStockItem,
} from '../stock/service.js';

const idParamsSchema = z.object({ id: z.uuid() });

export function registerStockRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);
  const manage = [authenticate, requirePermission('stock:manage')];

  app.get('/stock-items', { preHandler: manage }, async (request) => {
    const items = await listStockItems(deps.db, mustAuth(request).user.businessId);
    return { items };
  });

  app.post('/stock-items', { preHandler: manage }, async (request, reply) => {
    const input = createStockItemSchema.parse(request.body);
    const result = await createStockItem(deps.db, mustAuth(request).user, input);
    return reply.status(201).send(result);
  });

  app.patch('/stock-items/:id', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateStockItemSchema.parse(request.body);
    const item = await updateStockItem(deps.db, mustAuth(request).user, id, input);
    return { item };
  });

  app.get('/stock-items/:id/movements', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = stockMovementsQuerySchema.parse(request.query);
    const movements = await listStockMovements(
      deps.db,
      mustAuth(request).user.businessId,
      id,
      query,
    );
    return { movements };
  });

  app.post('/stock-items/:id/movements', { preHandler: manage }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = stockMovementInputSchema.parse(request.body);
    const result = await recordStockMovement(deps.db, mustAuth(request).user, id, input);
    return reply.status(201).send(result);
  });

  app.get('/products/:id/recipe', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const recipe = await getProductRecipe(deps.db, mustAuth(request).user.businessId, id);
    return { recipe };
  });

  app.put('/products/:id/recipe', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateRecipeSchema.parse(request.body);
    const recipe = await updateProductRecipe(deps.db, mustAuth(request).user, id, input);
    return { recipe };
  });
}
