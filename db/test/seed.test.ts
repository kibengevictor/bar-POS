import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, runSeed } from '../src/index.js';
import { createTempDatabase } from './database.js';

const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface DemoCounts {
  businesses: number;
  users: number;
  payment_methods: number;
  register_payment_methods: number;
  registers: number;
  tables: number;
  categories: number;
  products: number;
  stock_items: number;
  recipe_items: number;
  stock_movements: number;
  counters: number;
}

suite('demo seed', () => {
  let pool: Pool;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    pool = new Pool({ connectionString: database!.url });
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  async function counts(): Promise<DemoCounts> {
    const result = await pool.query<DemoCounts>(`
      SELECT
        (SELECT count(*)::int FROM businesses) AS businesses,
        (SELECT count(*)::int FROM users) AS users,
        (SELECT count(*)::int FROM payment_methods) AS payment_methods,
        (SELECT count(*)::int FROM register_payment_methods) AS register_payment_methods,
        (SELECT count(*)::int FROM registers) AS registers,
        (SELECT count(*)::int FROM tables) AS "tables",
        (SELECT count(*)::int FROM categories) AS categories,
        (SELECT count(*)::int FROM products) AS products,
        (SELECT count(*)::int FROM stock_items) AS stock_items,
        (SELECT count(*)::int FROM recipe_items) AS recipe_items,
        (SELECT count(*)::int FROM stock_movements) AS stock_movements,
        (SELECT count(*)::int FROM counters) AS counters
    `);
    return result.rows[0]!;
  }

  const expected: DemoCounts = {
    businesses: 1,
    users: 3,
    payment_methods: 4,
    register_payment_methods: 4,
    registers: 1,
    tables: 8,
    categories: 4,
    products: 8,
    stock_items: 8,
    recipe_items: 11,
    stock_movements: 8,
    counters: 2,
  };

  it('loads the documented demo dataset', async () => {
    expect(await counts()).toEqual(expected);
  });

  it('is idempotent when run repeatedly', async () => {
    await runSeed(database!.url);
    await runSeed(database!.url);
    expect(await counts()).toEqual(expected);
  });

  it('seeds the three documented roles and enabled payment methods', async () => {
    const roles = await pool.query<{ role: string }>(`SELECT role FROM users ORDER BY role`);
    expect(roles.rows.map((row) => row.role)).toEqual(['cashier', 'manager', 'owner']);

    const methods = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM register_payment_methods
        WHERE business_id = $1 AND enabled`,
      ['11111111-1111-4111-8111-111111111111'],
    );
    expect(methods.rows[0]?.count).toBe(4);
  });

  it('keeps cached stock on_hand equal to the movement total', async () => {
    const mismatches = await pool.query(`
      SELECT stock_items.id, stock_items.on_hand, sum(stock_movements.quantity) AS movement_total
        FROM stock_items
        LEFT JOIN stock_movements ON stock_movements.stock_item_id = stock_items.id
       GROUP BY stock_items.id, stock_items.on_hand
      HAVING stock_items.on_hand <> COALESCE(sum(stock_movements.quantity), 0)
    `);
    expect(mismatches.rows).toEqual([]);
  });

  it('refuses to run in production without an explicit override', async () => {
    await expect(runSeed(database!.url, { environment: 'production' })).rejects.toThrow(
      /production/,
    );
  });
});
