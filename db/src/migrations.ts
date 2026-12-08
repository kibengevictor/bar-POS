import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
const MIGRATION_FILENAME = /^(\d{3,})_([a-z0-9_]+)\.sql$/i;
const ADVISORY_LOCK_KEY = 7_427_274_001;

export interface MigrationFile {
  version: number;
  name: string;
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
  appliedAt: Date;
}

export interface MigrationStatus {
  current: boolean;
  applied: string[];
  pending: string[];
  missing: string[];
  mismatched: string[];
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
  logger?: (message: string) => void;
}

export async function listMigrations(
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const files: MigrationFile[] = [];
  const seenVersions = new Map<number, string>();

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const match = MIGRATION_FILENAME.exec(entry.name);
    if (match === null) {
      continue;
    }
    const versionText = match[1];
    const name = entry.name;
    if (versionText === undefined) {
      continue;
    }
    const version = Number.parseInt(versionText, 10);
    if (!Number.isSafeInteger(version)) {
      throw new Error(`Migration version is not a safe integer: ${name}`);
    }
    const previous = seenVersions.get(version);
    if (previous !== undefined) {
      throw new Error(`Duplicate migration version ${version}: ${previous} and ${name}`);
    }
    seenVersions.set(version, name);

    const sql = await readFile(path.join(migrationsDir, name), 'utf8');
    files.push({
      version,
      name,
      checksum: createHash('sha256').update(sql).digest('hex'),
      sql,
    });
  }

  files.sort((a, b) => a.version - b.version);
  return files;
}

function computeStatus(files: MigrationFile[], applied: AppliedMigration[]): MigrationStatus {
  const appliedByName = new Map(applied.map((migration) => [migration.name, migration]));
  const fileNames = new Set(files.map((file) => file.name));

  const pending = files.filter((file) => !appliedByName.has(file.name)).map((file) => file.name);
  const missing = applied.filter((migration) => !fileNames.has(migration.name)).map((m) => m.name);
  const mismatched = files
    .filter((file) => {
      const record = appliedByName.get(file.name);
      return record !== undefined && record.checksum !== file.checksum;
    })
    .map((file) => file.name);

  return {
    current: pending.length === 0 && missing.length === 0 && mismatched.length === 0,
    applied: applied.map((migration) => migration.name),
    pending,
    missing,
    mismatched,
  };
}

async function ensureMigrationsTable(client: Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function readApplied(client: Client | Pool): Promise<AppliedMigration[]> {
  const table = await client.query<{ present: boolean }>(
    `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present`,
  );
  if (table.rows[0]?.present !== true) {
    return [];
  }

  const result = await client.query<{ name: string; checksum: string; applied_at: Date }>(
    `SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name`,
  );
  return result.rows.map((row) => ({
    name: row.name,
    checksum: row.checksum,
    appliedAt: row.applied_at,
  }));
}

export async function runMigrations(
  databaseUrl: string,
  options: RunMigrationsOptions = {},
): Promise<MigrationStatus> {
  const log = options.logger ?? (() => undefined);
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    await ensureMigrationsTable(client);

    const files = await listMigrations(options.migrationsDir);
    const before = computeStatus(files, await readApplied(client));

    if (before.mismatched.length > 0) {
      throw new Error(
        `Migration checksum mismatch for: ${before.mismatched.join(', ')}. History must not be edited.`,
      );
    }
    if (before.missing.length > 0) {
      throw new Error(
        `Applied migrations are missing from the repository: ${before.missing.join(', ')}.`,
      );
    }

    const appliedNames = new Set(before.applied);
    for (const file of files) {
      if (appliedNames.has(file.name)) {
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(file.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          file.name,
          file.checksum,
        ]);
        await client.query('COMMIT');
        log(`applied ${file.name}`);
      } catch (error) {
        await client.query('ROLLBACK');
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${file.name} failed: ${message}`, { cause: error });
      }
    }

    return computeStatus(files, await readApplied(client));
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}

export async function checkMigrations(
  pool: Pool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationStatus> {
  const files = await listMigrations(migrationsDir);
  const applied = await readApplied(pool);
  return computeStatus(files, applied);
}
