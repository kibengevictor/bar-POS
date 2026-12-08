import { checkMigrations } from '@barpos/db';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { DbContext } from '../db/index.js';

export function registerHealthRoutes(app: FastifyInstance, context: DbContext): void {
  app.get('/health', async () => ({
    status: 'ok',
    service: 'barpos-api',
    uptime_seconds: Math.round(process.uptime()),
  }));

  app.get('/ready', async (request, reply) => {
    const checks = { database: false, migrations: false };

    try {
      await sql`select 1`.execute(context.db);
      checks.database = true;
      const status = await checkMigrations(context.pool);
      checks.migrations = status.current;
    } catch (error) {
      request.log.warn({ err: error }, 'readiness check failed');
    }

    const ready = checks.database && checks.migrations;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ok' : 'error',
      checks,
    });
  });
}
