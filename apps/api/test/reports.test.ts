import { runMigrations, runSeed } from '@barpos/db';
import type {
  ApiErrorBody,
  AuditReport,
  OpenTabsReport,
  OrderSummary,
  SalesReport,
  SessionSummary,
  StockReport,
  SyncOrderResult,
  VoidRefundReport,
} from '@barpos/shared';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { closeDb, createDb, type DbContext } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { testConfig } from './helpers.js';
import { createTempDatabase } from './temp-database.js';

const DEMO_PASSWORD = 'barpos-dev-password';
const DEMO_REGISTER = '11111111-1111-4111-8111-111111111201';
const CASH_METHOD = '11111111-1111-4111-8111-111111111301';
const CLUB_BEER = '11111111-1111-4111-8111-111111111501';
const COCA_COLA = '11111111-1111-4111-8111-111111111508';
const CLUB_STOCK = '11111111-1111-4111-8111-111111111603';
const RANGE = 'from=2000-01-01&to=2100-12-31';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface LoginBody {
  token: string;
  user: { id: string; name: string; role: string };
}

suite('management reports', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let cashierToken: string;
  let managerToken: string;
  let sessionId: string;
  let paidOrder: OrderSummary;
  let openOrder: OrderSummary;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    const config = testConfig({ databaseUrl: database!.url });
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });
    pool = new Pool({ connectionString: database!.url });

    cashierToken = (await login('cashier')).token;
    managerToken = (await login('manager')).token;
    sessionId = (await openSession()).id;

    paidOrder = await createOrder(
      cashierToken,
      [line(CLUB_BEER, 2, 500), line(COCA_COLA, 1)],
      [{ id: randomUUID(), payment_method_id: CASH_METHOD, amount: 9_600 }],
    );

    const paidRefund = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${paidOrder.id}/refund`,
      headers: bearer(managerToken),
      payload: {
        id: randomUUID(),
        session_id: sessionId,
        payment_method_id: CASH_METHOD,
        reference: null,
        reason: 'One soft drink returned',
        lines: [
          {
            original_line_id: paidOrder.lines.find((item) => item.product_id === COCA_COLA)!.id,
            qty: 1,
            restock: false,
          },
        ],
      },
    });
    expect(paidRefund.statusCode).toBe(200);

    openOrder = await createOrder(cashierToken, [line(CLUB_BEER, 1), line(COCA_COLA, 2)]);

    const voided = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${openOrder.id}/lines/${
        openOrder.lines.find((item) => item.product_id === COCA_COLA)!.id
      }/void`,
      headers: bearer(cashierToken),
      payload: {
        reason: 'Spilled',
        approval: { username: 'manager', pin: '1234' },
      },
    });
    expect(voided.statusCode).toBe(200);
  });

  afterAll(async () => {
    if (app !== undefined) {
      await app.close();
    }
    if (context !== undefined) {
      await closeDb(context);
    }
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  function bearer(token: string): { authorization: string } {
    return { authorization: `Bearer ${token}` };
  }

  async function login(username: string): Promise<LoginBody> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: DEMO_PASSWORD },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as LoginBody;
  }

  async function openSession(): Promise<SessionSummary> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: bearer(cashierToken),
      payload: {
        register_id: DEMO_REGISTER,
        opening_cash: 100_000,
        opening_note: 'Reports suite',
      },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { session: SessionSummary }).session;
  }

  function line(
    productId: string,
    qty: number,
    discountBp = 0,
  ): { id: string; product_id: string; qty: number; discount_bp: number; note: null } {
    return {
      id: randomUUID(),
      product_id: productId,
      qty,
      discount_bp: discountBp,
      note: null,
    };
  }

  async function createOrder(
    token: string,
    lines: ReturnType<typeof line>[],
    payments: Array<{ id: string; payment_method_id: string; amount: number }> = [],
  ): Promise<OrderSummary> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/orders/sync',
      headers: bearer(token),
      payload: {
        order: {
          id: randomUUID(),
          session_id: sessionId,
          table_id: null,
          tab_name: `Report ${randomUUID().slice(0, 6)}`,
          note: null,
          lines,
        },
        payments,
      },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as SyncOrderResult).order;
  }

  async function report<T>(path: string, token = managerToken): Promise<T> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1${path}`,
      headers: bearer(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as T;
  }

  it('builds sales totals, groupings, payment methods and staff performance', async () => {
    const sales = await report<SalesReport>(`/reports/sales?${RANGE}`);

    expect(sales.totals).toMatchObject({
      paid_orders: 1,
      refund_orders: 1,
      gross_sales: 9_600,
      refunds: 2_000,
      net_sales: 7_600,
      discounts: 400,
      items_sold: 3,
    });
    expect(sales.by_day).toHaveLength(1);
    expect(sales.by_day[0]).toMatchObject({
      paid_orders: 1,
      refund_orders: 1,
      gross_sales: 9_600,
      refunds: 2_000,
      net_sales: 7_600,
      discounts: 400,
      items_sold: 3,
    });
    expect(sales.by_product.find((row) => row.product_id === CLUB_BEER)).toMatchObject({
      product_name: 'Club Beer',
      category_name: 'Beers',
      qty_sold: 2,
      revenue: 7_600,
    });
    expect(sales.by_category.find((row) => row.category_name === 'Beers')).toMatchObject({
      qty_sold: 2,
      revenue: 7_600,
    });
    expect(
      sales.by_payment_method.find((row) => row.payment_method_id === CASH_METHOD),
    ).toMatchObject({
      payment_count: 2,
      amount: 7_600,
    });
    expect(sales.by_staff).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ staff_name: 'Demo Cashier', gross_sales: 9_600 }),
        expect.objectContaining({ staff_name: 'Demo Manager', refunds: 2_000 }),
      ]),
    );
    expect(sales.by_hour.length).toBeGreaterThan(0);
  });

  it('exports sales and open-tab reports as CSV', async () => {
    const sales = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/sales?${RANGE}&format=csv`,
      headers: bearer(managerToken),
    });
    expect(sales.statusCode).toBe(200);
    expect(sales.headers['content-type']).toContain('text/csv');
    expect(sales.headers['content-disposition']).toContain('sales-2000-01-01');
    expect(sales.body.split('\r\n')[0]).toContain('gross_sales');
    expect(sales.body).toContain('7600');

    const tabs = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/open-tabs?format=csv',
      headers: bearer(managerToken),
    });
    expect(tabs.statusCode).toBe(200);
    expect(tabs.headers['content-type']).toContain('text/csv');
    expect(tabs.body.split('\r\n')[0]).toContain('age_minutes');
    expect(tabs.body).toContain(openOrder.id);
  });

  it('lists open tabs with age, totals and amount due', async () => {
    const tabs = await report<OpenTabsReport>('/reports/open-tabs');

    expect(tabs.totals).toMatchObject({ orders: 1, total: 4_000, paid_total: 0, due: 4_000 });
    expect(tabs.rows).toHaveLength(1);
    expect(tabs.rows[0]).toMatchObject({
      order_id: openOrder.id,
      session_number: expect.any(String),
      register_name: 'Main Bar',
      total: 4_000,
      due: 4_000,
      created_by_name: 'Demo Cashier',
    });
    expect(tabs.rows[0]!.age_minutes).toBeGreaterThanOrEqual(0);
  });

  it('reports voids, refunds and discounts with reasons and totals', async () => {
    const reportBody = await report<VoidRefundReport>(`/reports/voids-refunds?${RANGE}`);

    expect(reportBody.totals).toEqual({
      voids: 1,
      void_amount: 4_000,
      refunds: 1,
      refund_amount: 2_000,
      discounts: 1,
      discount_amount: 400,
    });
    expect(reportBody.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'void',
          product_name: 'Coca-Cola',
          amount: 4_000,
          reason: 'Spilled',
          actor_name: 'Demo Manager',
        }),
        expect.objectContaining({
          kind: 'refund',
          amount: 2_000,
          reason: 'One soft drink returned',
          actor_name: 'Demo Manager',
        }),
        expect.objectContaining({
          kind: 'discount',
          product_name: 'Club Beer',
          amount: 400,
          actor_name: 'Demo Cashier',
        }),
      ]),
    );
  });

  it('reports stock levels and audit events, with CSV export', async () => {
    const stock = await report<StockReport>(`/reports/stock?${RANGE}`);
    expect(stock.levels.find((row) => row.stock_item_id === CLUB_STOCK)).toMatchObject({
      name: 'Club Beer Bottle',
      base_unit: 'unit',
      below_reorder: expect.any(Boolean),
      negative: false,
    });
    expect(stock.variance).toEqual([]);

    const stockCsv = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/stock?${RANGE}&format=csv`,
      headers: bearer(managerToken),
    });
    expect(stockCsv.statusCode).toBe(200);
    expect(stockCsv.body).toContain('"section"');
    expect(stockCsv.body).toContain('"level"');

    const audit = await report<AuditReport>(`/reports/audit?${RANGE}&action=order.line_voided`);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      action: 'order.line_voided',
      entity_type: 'order',
      entity_id: openOrder.id,
      actor_name: 'Demo Cashier',
      reason: 'Spilled',
    });

    const auditCsv = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/audit?${RANGE}&format=csv`,
      headers: bearer(managerToken),
    });
    expect(auditCsv.statusCode).toBe(200);
    expect(auditCsv.body).toContain('"action"');
    expect(auditCsv.body).toContain('order.line_voided');
  });

  it('enforces report permissions and date validation', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/sales?${RANGE}`,
      headers: bearer(cashierToken),
    });
    expect(forbidden.statusCode).toBe(403);

    const forbiddenAudit = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/audit?${RANGE}`,
      headers: bearer(cashierToken),
    });
    expect(forbiddenAudit.statusCode).toBe(403);

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/sales?from=2026-12-31&to=2026-01-01',
      headers: bearer(managerToken),
    });
    expect(invalid.statusCode).toBe(400);
    expect((invalid.json() as ApiErrorBody).error.code).toBe('VALIDATION_FAILED');
  });
});
