import './load-env.js';
import { Pool } from 'pg';
import { checkMigrations } from './migrations.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('DATABASE_URL is required to check migrations.');
  process.exitCode = 1;
} else {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const status = await checkMigrations(pool);
    console.log(JSON.stringify(status, null, 2));
    if (!status.current) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
