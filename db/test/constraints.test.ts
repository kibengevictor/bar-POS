import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, runSeed } from '../src/index.js';
import { createTempDatabase } from './database.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const CASHIER = '11111111-1111-4111-8111-111111111103';
const REGISTER = '11111111-1111-4111-8111-111111111201';
const BEER_CATEGORY = '11111111-1111-4111-8111-111111111401';
const CLUB_PRODUCT = '11111111-1111-4111-8111-111111111501';
const NILE_PRODUCT = '11111111-1111-4111-8111-111111111502';
const GIN_STOCK = '11111111-1111-4111-8111-111111111601';
const MTN_METHOD = '11111111-1111-4111-8111-111111111302';
const OPENING_MOVEMENT = '11111111-1111-4111-8111-111111111901';

const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

suite('schema constraints', () => {
  let pool: Pool;
  let sessionId: string;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    pool = new Pool({ connectionString: database!.url });
    sessionId = await newSession(REGISTER);
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  async function newRegister(): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO registers (business_id, name) VALUES ($1, $2) RETURNING id`,
      [BUSINESS, `Test Register ${randomUUID()}`],
    );
    return result.rows[0]!.id;
  }

  async function newSession(registerId: string, openingCash = 0): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO sessions (business_id, register_id, number, opened_by, opening_cash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [BUSINESS, registerId, `S-${randomUUID()}`, CASHIER, openingCash],
    );
    return result.rows[0]!.id;
  }

  async function newOrder(status: 'open' | 'paid', receipt?: string): Promise<string> {
    const id = randomUUID();
    if (status === 'paid') {
      await pool.query(
        `INSERT INTO orders (
           id, business_id, session_id, register_id, receipt_no, status, created_by, paid_by, paid_at
         ) VALUES ($1, $2, $3, $4, $5, 'paid', $6, $6, now())`,
        [id, BUSINESS, sessionId, REGISTER, receipt ?? `R-${randomUUID()}`, CASHIER],
      );
    } else {
      await pool.query(
        `INSERT INTO orders (id, business_id, session_id, register_id, status, created_by)
         VALUES ($1, $2, $3, $4, 'open', $5)`,
        [id, BUSINESS, sessionId, REGISTER, CASHIER],
      );
    }
    return id;
  }

  interface LineOptions {
    qty?: number;
    unitPrice?: number;
    lineTotal?: number;
    lineTax?: number;
  }

  async function insertLine(orderId: string, options: LineOptions = {}): Promise<void> {
    const qty = options.qty ?? 1;
    const unitPrice = options.unitPrice ?? 1000;
    const lineTotal = options.lineTotal ?? unitPrice * qty;
    const lineTax = options.lineTax ?? 0;
    await pool.query(
      `INSERT INTO order_lines (
         id, business_id, order_id, product_id, name_snapshot,
         unit_price, qty, line_total, line_tax
       ) VALUES ($1, $2, $3, $4, 'Test line', $5, $6, $7, $8)`,
      [randomUUID(), BUSINESS, orderId, CLUB_PRODUCT, unitPrice, qty, lineTotal, lineTax],
    );
  }

  interface PaymentOptions {
    amount?: number;
    isChange?: boolean;
    reference?: string | null;
    status?: 'pending' | 'confirmed' | 'failed';
  }

  async function insertPayment(orderId: string, options: PaymentOptions = {}): Promise<void> {
    await pool.query(
      `INSERT INTO payments (
         id, business_id, order_id, session_id, payment_method_id,
         amount, is_change, reference, status, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        randomUUID(),
        BUSINESS,
        orderId,
        sessionId,
        MTN_METHOD,
        options.amount ?? 1000,
        options.isChange ?? false,
        options.reference ?? null,
        options.status ?? 'confirmed',
        CASHIER,
      ],
    );
  }

  it('gives every tenant table a business_id', async () => {
    const result = await pool.query<{ table_name: string }>(`
      SELECT t.table_name
        FROM information_schema.tables AS t
       WHERE t.table_schema = 'public'
         AND t.table_type = 'BASE TABLE'
         AND t.table_name NOT IN ('businesses', 'schema_migrations')
         AND NOT EXISTS (
           SELECT 1
             FROM information_schema.columns AS c
            WHERE c.table_schema = 'public'
              AND c.table_name = t.table_name
              AND c.column_name = 'business_id'
         )
       ORDER BY t.table_name
    `);
    expect(result.rows.map((row) => row.table_name)).toEqual([]);
  });

  it('allows only one open session per register', async () => {
    const registerId = await newRegister();
    const first = await newSession(registerId);

    await expect(newSession(registerId)).rejects.toThrow(/one_active_session_per_register/);

    await pool.query(
      `UPDATE sessions
          SET status = 'closed', closed_by = $2, closed_at = now(),
              expected_cash = 0, counted_cash = 0, cash_difference = 0,
              closing_report = '{"version": 1}'::jsonb
        WHERE id = $1`,
      [first, CASHIER],
    );
    await expect(
      pool.query(`UPDATE sessions SET closing_report = '{"version": 2}'::jsonb WHERE id = $1`, [
        first,
      ]),
    ).rejects.toThrow(/immutable except for notes/);
    await expect(
      pool.query(`UPDATE sessions SET closing_note = 'Handover note' WHERE id = $1`, [first]),
    ).resolves.toBeDefined();
    await expect(newSession(registerId)).resolves.toBeTypeOf('string');
  });

  it('keeps receipt numbers unique per business', async () => {
    const receipt = `R-${randomUUID()}`;
    await newOrder('paid', receipt);
    await expect(newOrder('paid', receipt)).rejects.toThrow(/orders_receipt_uq/);
  });

  it('keeps barcodes unique only inside a business', async () => {
    await expect(
      pool.query(
        `INSERT INTO products (business_id, category_id, name, price, barcode)
         VALUES ($1, $2, 'Duplicate barcode', 1000, '8900000000011')`,
        [BUSINESS, BEER_CATEGORY],
      ),
    ).rejects.toThrow(/products_barcode_uq/);

    const otherBusiness = randomUUID();
    await pool.query(`INSERT INTO businesses (id, name) VALUES ($1, 'Other Bar')`, [otherBusiness]);
    const otherCategory = randomUUID();
    await pool.query(
      `INSERT INTO categories (id, business_id, name) VALUES ($1, $2, 'Other Beers')`,
      [otherCategory, otherBusiness],
    );
    await expect(
      pool.query(
        `INSERT INTO products (business_id, category_id, name, price, barcode)
         VALUES ($1, $2, 'Duplicate barcode', 1000, '8900000000011')`,
        [otherBusiness, otherCategory],
      ),
    ).resolves.toBeDefined();
  });

  it('rejects cross-business relationships', async () => {
    const otherBusiness = randomUUID();
    await pool.query(`INSERT INTO businesses (id, name) VALUES ($1, 'Other Bar')`, [otherBusiness]);
    const orderId = await newOrder('open');

    await expect(
      pool.query(
        `INSERT INTO order_lines (
           id, business_id, order_id, product_id, name_snapshot,
           unit_price, qty, line_total, line_tax
         ) VALUES ($1, $2, $3, $4, 'Cross tenant', 1000, 1, 1000, 0)`,
        [randomUUID(), otherBusiness, orderId, CLUB_PRODUCT],
      ),
    ).rejects.toThrow(/order_lines_(order|product)_fk/);

    await expect(
      pool.query(
        `INSERT INTO recipe_items (business_id, product_id, stock_item_id, quantity)
         VALUES ($1, $2, $3, 1)`,
        [otherBusiness, NILE_PRODUCT, GIN_STOCK],
      ),
    ).rejects.toThrow(/recipe_items_(product|stock_item)_fk/);
  });

  it('rejects invalid values at the database boundary', async () => {
    const orderId = await newOrder('open');

    await expect(insertLine(orderId, { qty: 0 })).rejects.toThrow(/order_lines_qty/);
    await expect(insertLine(orderId, { unitPrice: -1, lineTotal: 1000 })).rejects.toThrow(
      /order_lines_unit_price_check/,
    );
    await expect(insertLine(orderId, { qty: -1, lineTotal: 100 })).rejects.toThrow(
      /order_lines_qty_sign_check/,
    );

    await expect(
      pool.query(
        `INSERT INTO products (business_id, category_id, name, price, tax_rate_bp)
         VALUES ($1, $2, 'Bad tax', 1000, 10001)`,
        [BUSINESS, BEER_CATEGORY],
      ),
    ).rejects.toThrow(/products_tax_rate_bp_check/);

    await expect(
      pool.query(
        `INSERT INTO users (
           business_id, name, username, password_hash, role, max_discount_bp
         ) VALUES ($1, 'Bad User', 'bad-user', 'x', 'cashier', 10001)`,
        [BUSINESS],
      ),
    ).rejects.toThrow(/users_max_discount_bp_check/);

    const registerId = await newRegister();
    await expect(newSession(registerId, -1)).rejects.toThrow(/sessions_opening_cash_check/);

    await expect(insertPayment(orderId, { amount: 0 })).rejects.toThrow(/payments_amount_check/);
    await expect(insertPayment(orderId, { amount: 100, isChange: true })).rejects.toThrow(
      /payments_change_sign_check/,
    );

    await expect(
      pool.query(
        `INSERT INTO cash_movements (
           id, business_id, session_id, kind, amount, reason, created_by
         ) VALUES ($1, $2, $3, 'in', 0, 'Bad amount', $4)`,
        [randomUUID(), BUSINESS, sessionId, CASHIER],
      ),
    ).rejects.toThrow(/cash_movements_amount_check/);

    await expect(
      pool.query(
        `INSERT INTO stock_movements (business_id, stock_item_id, kind, quantity, reason, created_by)
         VALUES ($1, $2, 'adjustment', 0, 'Bad quantity', $3)`,
        [BUSINESS, GIN_STOCK, CASHIER],
      ),
    ).rejects.toThrow(/stock_movements_quantity_check/);

    await expect(
      pool.query(
        `INSERT INTO recipe_items (business_id, product_id, stock_item_id, quantity)
         VALUES ($1, $2, $3, 0)`,
        [BUSINESS, NILE_PRODUCT, GIN_STOCK],
      ),
    ).rejects.toThrow(/recipe_items_quantity_check/);
  });

  it('requires complete paid orders and closed sessions', async () => {
    await expect(
      pool.query(
        `INSERT INTO orders (id, business_id, session_id, register_id, status, created_by)
         VALUES ($1, $2, $3, $4, 'paid', $5)`,
        [randomUUID(), BUSINESS, sessionId, REGISTER, CASHIER],
      ),
    ).rejects.toThrow(/orders_paid_fields_check/);

    await expect(
      pool.query(`UPDATE sessions SET status = 'closed' WHERE id = $1`, [sessionId]),
    ).rejects.toThrow(/sessions_close_fields_check/);
  });

  it('rejects duplicate confirmed payment references per business', async () => {
    const orderId = await newOrder('paid');
    await insertPayment(orderId, { reference: 'MOMO-TEST-REFERENCE' });

    await expect(insertPayment(orderId, { reference: 'MOMO-TEST-REFERENCE' })).rejects.toThrow(
      /payments_reference_confirmed_uq/,
    );

    await expect(
      insertPayment(orderId, { reference: 'MOMO-TEST-REFERENCE', status: 'failed' }),
    ).resolves.toBeUndefined();
  });

  it('blocks deletes of financial rows', async () => {
    const orderId = await newOrder('open');
    await expect(pool.query(`DELETE FROM orders WHERE id = $1`, [orderId])).rejects.toThrow(
      /permanent/,
    );
    await expect(pool.query(`DELETE FROM sessions WHERE id = $1`, [sessionId])).rejects.toThrow(
      /permanent/,
    );
  });

  it('blocks changes to stock movements', async () => {
    await expect(
      pool.query(`UPDATE stock_movements SET quantity = 1 WHERE id = $1`, [OPENING_MOVEMENT]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query(`DELETE FROM stock_movements WHERE id = $1`, [OPENING_MOVEMENT]),
    ).rejects.toThrow(/append-only/);
  });
});
