import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const DEFAULT_SEED_DIR = fileURLToPath(new URL('../seed', import.meta.url));
const SEED_FILENAME = /^\d{3,}_[a-z0-9_]+\.sql$/i;
const SEED_ADVISORY_LOCK_KEY = 7_427_274_002;

export interface SeedFile {
  name: string;
  sql: string;
}

export interface RunSeedOptions {
  seedDir?: string;
  logger?: (message: string) => void;
  allowProduction?: boolean;
  environment?: string;
}

export async function listSeedFiles(seedDir = DEFAULT_SEED_DIR): Promise<SeedFile[]> {
  const entries = await readdir(seedDir, { withFileTypes: true });
  const files: SeedFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !SEED_FILENAME.test(entry.name)) {
      continue;
    }
    files.push({
      name: entry.name,
      sql: await readFile(path.join(seedDir, entry.name), 'utf8'),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

export async function runSeed(
  databaseUrl: string,
  options: RunSeedOptions = {},
): Promise<string[]> {
  const environment = options.environment ?? process.env.NODE_ENV ?? 'development';
  const productionOverride =
    options.allowProduction === true || process.env.ALLOW_DEMO_SEED === '1';
  if (environment === 'production' && !productionOverride) {
    throw new Error(
      'Refusing to load demo seed data in production. Set ALLOW_DEMO_SEED=1 only if you are certain.',
    );
  }

  const log = options.logger ?? (() => undefined);
  const files = await listSeedFiles(options.seedDir);
  if (files.length === 0) {
    throw new Error('No demo seed files found.');
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SEED_ADVISORY_LOCK_KEY]);
    for (const file of files) {
      await client.query(file.sql);
      log(`seeded ${file.name}`);
    }
    await client.query('COMMIT');
    return files.map((file) => file.name);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Demo seed failed: ${message}`, { cause: error });
  } finally {
    await client.end();
  }
}
