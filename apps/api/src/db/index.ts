import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { Config } from '../config.js';

// M1 replaces this with the typed table definitions. Raw SQL is used for the
// readiness check, so an empty map is enough at this stage.
export type Database = Record<string, never>;

export interface DbContext {
  db: Kysely<Database>;
  pool: Pool;
}

export function createDb(config: Config, existingPool?: Pool): DbContext {
  const pool =
    existingPool ??
    new Pool({
      connectionString: config.databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15_000,
      application_name: 'barpos-api',
    });

  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

export async function closeDb(context: DbContext): Promise<void> {
  await context.db.destroy();
}
