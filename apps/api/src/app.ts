import cors from '@fastify/cors';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import type { DbContext } from './db/index.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerRequestId } from './plugins/request-id.js';
import { registerHealthRoutes } from './routes/health.js';

export interface AppDependencies {
  config: Config;
  logger: Logger;
  db: DbContext;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    // Fastify's instance generic follows the logger type. Pino implements the
    // FastifyBaseLogger contract, and this keeps helpers on the default generic.
    loggerInstance: deps.logger as FastifyBaseLogger,
    genReqId: () => randomUUID(),
    logController: new LogController({ requestIdLogLabel: 'request_id' }),
    bodyLimit: 1_048_576,
  });

  await app.register(cors, {
    origin: deps.config.corsOrigins,
    credentials: true,
  });

  registerRequestId(app);
  registerErrorHandler(app);
  registerHealthRoutes(app, deps.db);

  return app;
}
