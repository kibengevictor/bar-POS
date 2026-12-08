import type { ApiErrorBody } from '@barpos/shared';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { closeDb, createDb, type DbContext } from '../src/db/index.js';
import { AppError } from '../src/errors.js';
import { createLogger } from '../src/logger.js';
import { testConfig } from './helpers.js';

describe('api foundation', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;

  beforeAll(async () => {
    const config = testConfig();
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });

    app.get('/test/forbidden', async () => {
      throw new AppError('FORBIDDEN', { details: { reason: 'void requires approval' } });
    });
    app.get('/test/unhandled', async () => {
      throw new Error('secret internal detail');
    });
    app.get(
      '/test/validated',
      {
        schema: {
          querystring: {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
        },
      },
      async () => ({ ok: true }),
    );
  });

  afterAll(async () => {
    await app.close();
    await closeDb(context);
  });

  it('answers GET /health without touching the database', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok', service: 'barpos-api' });
  });

  it('uses the stable error envelope for unknown routes and echoes the request id', async () => {
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    const body = response.json() as ApiErrorBody;

    expect(response.statusCode).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.request_id).toBeTypeOf('string');
    expect(response.headers['x-request-id']).toBe(body.error.request_id);
  });

  it('maps application errors to their stable code', async () => {
    const response = await app.inject({ method: 'GET', url: '/test/forbidden' });
    const body = response.json() as ApiErrorBody;

    expect(response.statusCode).toBe(403);
    expect(body.error.code).toBe('FORBIDDEN');
    expect(body.error.details).toEqual({ reason: 'void requires approval' });
  });

  it('never leaks an internal error message or stack', async () => {
    const response = await app.inject({ method: 'GET', url: '/test/unhandled' });
    const body = response.json() as ApiErrorBody;

    expect(response.statusCode).toBe(500);
    expect(body.error.code).toBe('INTERNAL');
    expect(response.body).not.toContain('secret internal detail');
    expect(response.body).not.toContain('stack');
  });

  it('maps Fastify schema validation failures to the stable envelope', async () => {
    const response = await app.inject({ method: 'GET', url: '/test/validated' });
    const body = response.json() as ApiErrorBody;

    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.request_id).toBeTypeOf('string');
    expect(body.error.details).toBeInstanceOf(Array);
  });

  it('reports not ready when PostgreSQL is unavailable', async () => {
    const config = testConfig({
      databaseUrl: 'postgresql://barpos:barpos_dev@127.0.0.1:1/barpos_unreachable',
    });
    const logger = createLogger(config);
    const pool = new Pool({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: 250,
    });
    const unavailable = createDb(config, pool);
    const unavailableApp = await buildApp({ config, logger, db: unavailable });

    try {
      const response = await unavailableApp.inject({ method: 'GET', url: '/ready' });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        status: 'error',
        checks: { database: false, migrations: false },
      });
    } finally {
      await unavailableApp.close();
      await closeDb(unavailable);
    }
  });
});
