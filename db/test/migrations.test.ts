import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkMigrations, listMigrations, runMigrations } from '../src/migrations.js';
import { createTempDatabase } from './database.js';

const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

suite('migration runner', () => {
  let pool: Pool;

  beforeAll(async () => {
    const url = database!.url;
    await runMigrations(url);
    pool = new Pool({ connectionString: url });
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  it('discovers the versioned SQL files', async () => {
    const files = await listMigrations();
    expect(files.map((file) => file.name)).toEqual(
      expect.arrayContaining([
        '001_init.sql',
        '002_schema_hardening.sql',
        '003_auth_sessions.sql',
        '004_catalog_version.sql',
        '005_session_reports.sql',
      ]),
    );
    expect(files.every((file) => /^[a-f0-9]{64}$/.test(file.checksum))).toBe(true);
  });

  it('applies 001_init.sql and creates the core tables', async () => {
    const expected = [
      'audit_log',
      'auth_sessions',
      'businesses',
      'cash_movements',
      'catalog_versions',
      'categories',
      'counters',
      'order_lines',
      'orders',
      'payment_methods',
      'payments',
      'products',
      'recipe_items',
      'register_payment_methods',
      'registers',
      'schema_migrations',
      'sessions',
      'stock_items',
      'stock_movements',
      'tables',
      'users',
    ];
    const result = await pool.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [expected],
    );
    expect(new Set(result.rows.map((row) => row.table_name))).toEqual(new Set(expected));
  });

  it('stores closing reports on sessions', async () => {
    const column = await pool.query<{ data_type: string; is_nullable: string }>(
      `SELECT data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sessions'
          AND column_name = 'closing_report'`,
    );
    expect(column.rows[0]).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
  });

  it('blocks updates and deletes on append-only tables', async () => {
    const business = await pool.query<{ id: string }>(
      `INSERT INTO businesses (name) VALUES ('Test Bar') RETURNING id`,
    );
    const businessId = business.rows[0]?.id;
    expect(businessId).toBeTypeOf('string');

    const audit = await pool.query<{ id: string }>(
      `INSERT INTO audit_log (business_id, action, entity_type)
       VALUES ($1, 'test.append_only', 'test') RETURNING id`,
      [businessId],
    );
    const auditId = audit.rows[0]?.id;

    await expect(
      pool.query(`UPDATE audit_log SET action = 'changed' WHERE id = $1`, [auditId]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM audit_log WHERE id = $1`, [auditId])).rejects.toThrow(
      /append-only/,
    );
  });

  it('increments catalogue versions and exposes them on changed rows', async () => {
    const business = await pool.query<{ id: string }>(
      `INSERT INTO businesses (name) VALUES ('Catalogue Version Test') RETURNING id`,
    );
    const businessId = business.rows[0]?.id;
    expect(businessId).toBeTypeOf('string');

    const initial = await pool.query<{ version: string }>(
      `SELECT version::text FROM catalog_versions WHERE business_id = $1`,
      [businessId],
    );
    expect(initial.rows[0]?.version).toBe('1');

    const category = await pool.query<{ id: string; catalog_version: string }>(
      `INSERT INTO categories (business_id, name)
       VALUES ($1, 'Beers')
       RETURNING id, catalog_version::text`,
      [businessId],
    );
    expect(category.rows[0]?.catalog_version).toBe('2');

    const updated = await pool.query<{ catalog_version: string }>(
      `UPDATE categories SET name = 'Beers and Ciders' WHERE id = $1
       RETURNING catalog_version::text`,
      [category.rows[0]?.id],
    );
    expect(updated.rows[0]?.catalog_version).toBe('3');

    const current = await pool.query<{ version: string }>(
      `SELECT version::text FROM catalog_versions WHERE business_id = $1`,
      [businessId],
    );
    expect(current.rows[0]?.version).toBe('3');

    await expect(
      pool.query(`DELETE FROM categories WHERE id = $1`, [category.rows[0]?.id]),
    ).rejects.toThrow(/permanent/);
  });

  it('blocks user deletes so history stays attributable', async () => {
    const business = await pool.query<{ id: string }>(
      `INSERT INTO businesses (name) VALUES ('User Delete Test') RETURNING id`,
    );
    const businessId = business.rows[0]?.id;
    const user = await pool.query<{ id: string }>(
      `INSERT INTO users (business_id, name, username, password_hash, role)
       VALUES ($1, 'Permanent User', 'permanent-user', 'x', 'cashier')
       RETURNING id`,
      [businessId],
    );
    const userId = user.rows[0]?.id;

    await expect(pool.query(`DELETE FROM users WHERE id = $1`, [userId])).rejects.toThrow(
      /permanent/,
    );
  });

  it('is idempotent when run again', async () => {
    const status = await runMigrations(database!.url);
    expect(status.current).toBe(true);
    expect(status.applied).toContain('001_init.sql');

    const count = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM schema_migrations`,
    );
    const files = await listMigrations();
    expect(count.rows[0]?.count).toBe(String(files.length));
  });

  it('reports current migration state through checkMigrations', async () => {
    const status = await checkMigrations(pool);
    expect(status).toMatchObject({
      current: true,
      pending: [],
      missing: [],
      mismatched: [],
    });
  });

  it('detects a checksum mismatch when committed history changes', async () => {
    const original = await pool.query<{ checksum: string }>(
      `SELECT checksum FROM schema_migrations WHERE name = '001_init.sql'`,
    );
    const checksum = original.rows[0]?.checksum;
    expect(checksum).toBeTypeOf('string');

    try {
      await pool.query(
        `UPDATE schema_migrations SET checksum = 'corrupted' WHERE name = '001_init.sql'`,
      );
      const status = await checkMigrations(pool);
      expect(status.current).toBe(false);
      expect(status.mismatched).toContain('001_init.sql');

      await expect(runMigrations(database!.url)).rejects.toThrow(/checksum mismatch/i);
    } finally {
      await pool.query(`UPDATE schema_migrations SET checksum = $1 WHERE name = '001_init.sql'`, [
        checksum,
      ]);
    }

    expect((await checkMigrations(pool)).current).toBe(true);
  });
});
