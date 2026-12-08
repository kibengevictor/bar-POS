import { runMigrations } from '@barpos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { closeDb, createDb, type DbContext } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { testConfig } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const suite = databaseUrl === undefined || databaseUrl === '' ? describe.skip : describe;

suite('GET /ready', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;

  beforeAll(async () => {
    if (databaseUrl === undefined || databaseUrl === '') {
      throw new Error('databaseUrl disappeared during test setup');
    }
    await runMigrations(databaseUrl);
    const config = testConfig({ databaseUrl });
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });
  });

  afterAll(async () => {
    if (app !== undefined) {
      await app.close();
    }
    if (context !== undefined) {
      await closeDb(context);
    }
  });

  it('reports the database and migration state', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      checks: { database: true, migrations: true },
    });
  });
});
