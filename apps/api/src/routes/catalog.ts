import {
  catalogQuerySchema,
  createCategorySchema,
  createPaymentMethodSchema,
  createProductSchema,
  createTableSchema,
  updateCategorySchema,
  updatePaymentMethodSchema,
  updateProductSchema,
  updateTableSchema,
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
  createCategory,
  createPaymentMethod,
  createProduct,
  createTable,
  getCatalog,
  updateCategory,
  updatePaymentMethod,
  updateProduct,
  updateTable,
} from '../catalog/service.js';
import { importProductsCsv } from '../catalog/import.js';

const idParamsSchema = z.object({ id: z.uuid() });
const importBodySchema = z.object({ csv: z.string().min(1).max(2_000_000) }).strict();

function extractCsv(body: unknown): string {
  if (typeof body === 'string') {
    return body;
  }
  return importBodySchema.parse(body).csv;
}

export function registerCatalogRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);
  const manage = [authenticate, requirePermission('catalog:manage')];
  const importer = [authenticate, requirePermission('catalog:import')];

  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });

  app.get('/catalog', { preHandler: authenticate }, async (request) => {
    const query = catalogQuerySchema.parse(request.query);
    return getCatalog(deps.db, mustAuth(request).user.businessId, query.since);
  });

  app.post('/categories', { preHandler: manage }, async (request, reply) => {
    const input = createCategorySchema.parse(request.body);
    const category = await createCategory(deps.db, mustAuth(request).user, input);
    return reply.status(201).send({ category });
  });

  app.patch('/categories/:id', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateCategorySchema.parse(request.body);
    const category = await updateCategory(deps.db, mustAuth(request).user, id, input);
    return { category };
  });

  app.post('/products', { preHandler: manage }, async (request, reply) => {
    const input = createProductSchema.parse(request.body);
    const product = await createProduct(deps.db, mustAuth(request).user, input);
    return reply.status(201).send({ product });
  });

  app.patch('/products/:id', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateProductSchema.parse(request.body);
    const product = await updateProduct(deps.db, mustAuth(request).user, id, input);
    return { product };
  });

  app.post('/products/import', { preHandler: importer, bodyLimit: 2_500_000 }, async (request) => {
    const result = await importProductsCsv(
      deps.db,
      mustAuth(request).user,
      extractCsv(request.body),
    );
    return result;
  });

  app.post('/payment-methods', { preHandler: manage }, async (request, reply) => {
    const input = createPaymentMethodSchema.parse(request.body);
    const paymentMethod = await createPaymentMethod(deps.db, mustAuth(request).user, input);
    return reply.status(201).send({ payment_method: paymentMethod });
  });

  app.patch('/payment-methods/:id', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updatePaymentMethodSchema.parse(request.body);
    const paymentMethod = await updatePaymentMethod(deps.db, mustAuth(request).user, id, input);
    return { payment_method: paymentMethod };
  });

  app.post('/tables', { preHandler: manage }, async (request, reply) => {
    const input = createTableSchema.parse(request.body);
    const table = await createTable(deps.db, mustAuth(request).user, input);
    return reply.status(201).send({ table });
  });

  app.patch('/tables/:id', { preHandler: manage }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = updateTableSchema.parse(request.body);
    const table = await updateTable(deps.db, mustAuth(request).user, id, input);
    return { table };
  });
}
