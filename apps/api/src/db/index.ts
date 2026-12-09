import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import type { Config } from '../config.js';
import type { Database } from './schema.js';

export type { Database } from './schema.js';

const INT8_OID = 20;

function parseSafeInt8(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`Database int8 value is outside the safe integer range: ${value}`);
  }
  return parsed;
}

types.setTypeParser(INT8_OID, parseSafeInt8);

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
