import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';

export interface TempDatabase {
  url: string;
  drop: () => Promise<void>;
}

function adminUrlFor(sourceUrl: string): string {
  const url = new URL(sourceUrl);
  url.pathname = '/postgres';
  return url.toString();
}

function databaseUrlFor(sourceUrl: string, name: string): string {
  const url = new URL(sourceUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function createTempDatabase(): Promise<TempDatabase | null> {
  const baseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (baseUrl === undefined || baseUrl === '') {
    return null;
  }

  const name = `barpos_test_${randomBytes(6).toString('hex')}`;
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe test database name: ${name}`);
  }

  const adminUrl = adminUrlFor(baseUrl);
  const admin = new Pool({ connectionString: adminUrl });
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }

  return {
    url: databaseUrlFor(baseUrl, name),
    drop: async () => {
      const pool = new Pool({ connectionString: adminUrl });
      try {
        await pool.query(
          `SELECT pg_terminate_backend(pid)
             FROM pg_stat_activity
            WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [name],
        );
        await pool.query(`DROP DATABASE IF EXISTS "${name}"`);
      } finally {
        await pool.end();
      }
    },
  };
}
