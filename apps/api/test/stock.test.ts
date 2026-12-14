import { runMigrations, runSeed } from '@barpos/db';
import type {
  ApiErrorBody,
  AuditReport,
  OrderSummary,
  SessionSummary,
  StockItemMovementResult,
  StockItemSummary,
  StockItemsResult,
  StockMovementsResult,
  StockRecipeResult,
  StockReport,
  SyncOrderResult,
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
const MOJITO = '11111111-1111-4111-8111-111111111507';
const CATEGORY = '11111111-1111-4111-8111-111111111402';
const RANGE = 'from=2000-01-01&to=2100-12-31';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface LoginBody {
  token: string;
  user: { id: string; name: string; role: string };
}

suite('stock and recipes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let cashierToken: string;
  let managerToken: string;
  let sessionId: string;
  let syrupId: string;
  let saleOrder: OrderSummary | null = null;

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
        opening_note: 'Stock suite',
      },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { session: SessionSummary }).session;
  }

  async function createStockItem(
    body: Record<string, unknown>,
    token = managerToken,
  ): Promise<StockItemMovementResult> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-items',
      headers: bearer(token),
      payload: body,
    });
    expect(response.statusCode).toBe(201);
    return response.json() as StockItemMovementResult;
  }

  async function getStockItem(id: string): Promise<StockItemSummary> {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/stock-items',
      headers: bearer(managerToken),
    });
    expect(response.statusCode).toBe(200);
    const items = (response.json() as StockItemsResult).items;
    const item = items.find((candidate) => candidate.id === id);
    expect(item).toBeDefined();
    return item!;
  }

  async function recordMovement(
    id: string,
    body: Record<string, unknown>,
  ): Promise<StockItemMovementResult> {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-items/${id}/movements`,
      headers: bearer(managerToken),
      payload: body,
    });
    expect(response.statusCode).toBe(201);
    return response.json() as StockItemMovementResult;
  }

  async function movements(id: string, query = ''): Promise<StockMovementsResult> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/stock-items/${id}/movements${query}`,
      headers: bearer(managerToken),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as StockMovementsResult;
  }

  it('restricts stock management to managers and owners', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/stock-items',
      headers: bearer(cashierToken),
    });
    expect(list.statusCode).toBe(403);
    expect((list.json() as ApiErrorBody).error.code).toBe('FORBIDDEN');

    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-items',
      headers: bearer(cashierToken),
      payload: { name: 'Cashier item', base_unit: 'unit' },
    });
    expect(create.statusCode).toBe(403);
  });

  it('creates stock items with opening movements and rejects duplicates', async () => {
    const created = await createStockItem({
      name: 'M9 Test Syrup',
      base_unit: 'ml',
      opening_quantity: '12.5',
      reorder_level: '5',
    });
    syrupId = created.item.id;

    expect(created.item).toMatchObject({
      name: 'M9 Test Syrup',
      base_unit: 'ml',
      on_hand: '12.500',
      reorder_level: '5.000',
      active: true,
      below_reorder: false,
      negative: false,
    });
    expect(created.movement).toMatchObject({
      kind: 'opening',
      quantity: '12.500',
      reason: 'Opening stock',
    });

    const listResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/stock-items',
      headers: bearer(managerToken),
    });
    expect(listResponse.statusCode).toBe(200);
    expect(
      (listResponse.json() as StockItemsResult).items.some((item) => item.id === syrupId),
    ).toBe(true);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-items',
      headers: bearer(managerToken),
      payload: { name: 'M9 Test Syrup', base_unit: 'ml' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as ApiErrorBody).error.code).toBe('NAME_TAKEN');

    const invalidUnit = await app.inject({
      method: 'POST',
      url: '/api/v1/stock-items',
      headers: bearer(managerToken),
      payload: { name: 'M9 Invalid Unit', base_unit: 'kg' },
    });
    expect(invalidUnit.statusCode).toBe(400);
  });

  it('records receipts, adjustments, wastage and stock takes', async () => {
    const receipt = await recordMovement(syrupId, {
      kind: 'receipt',
      quantity: '5.25',
      reason: 'Delivery',
    });
    expect(receipt.item.on_hand).toBe('17.750');
    expect(receipt.movement).toMatchObject({ kind: 'receipt', quantity: '5.250' });

    const adjustment = await recordMovement(syrupId, {
      kind: 'adjustment',
      quantity: '-2.5',
      reason: 'Correction',
    });
    expect(adjustment.item.on_hand).toBe('15.250');
    expect(adjustment.movement).toMatchObject({ kind: 'adjustment', quantity: '-2.500' });

    const wastage = await recordMovement(syrupId, {
      kind: 'wastage',
      quantity: '1.25',
      reason: 'Broken bottle',
    });
    expect(wastage.item.on_hand).toBe('14.000');
    expect(wastage.movement).toMatchObject({ kind: 'wastage', quantity: '-1.250' });

    const stockTake = await recordMovement(syrupId, {
      kind: 'stock_take',
      counted_quantity: '20.5',
      reason: 'Month end',
    });
    expect(stockTake.item.on_hand).toBe('20.500');
    expect(stockTake.movement).toMatchObject({ kind: 'adjustment', quantity: '6.500' });
    expect(stockTake.movement?.reason).toContain('counted 20.500');

    const history = await movements(syrupId);
    expect(history.movements.map((movement) => movement.kind)).toEqual([
      'adjustment',
      'wastage',
      'adjustment',
      'receipt',
      'opening',
    ]);

    const limited = await movements(syrupId, '?limit=2');
    expect(limited.movements).toHaveLength(2);
  });

  it('makes movement retries idempotent and validates the request', async () => {
    const id = randomUUID();
    const first = await recordMovement(syrupId, {
      id,
      kind: 'receipt',
      quantity: '1',
      reason: 'Retry test',
    });
    expect(first.item.on_hand).toBe('21.500');

    const retry = await recordMovement(syrupId, {
      id,
      kind: 'receipt',
      quantity: '1.000',
      reason: 'Retry test',
    });
    expect(retry.item.on_hand).toBe('21.500');
    expect(retry.movement?.id).toBe(first.movement?.id);

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-items/${syrupId}/movements`,
      headers: bearer(managerToken),
      payload: { id, kind: 'receipt', quantity: '2', reason: 'Different request' },
    });
    expect(conflict.statusCode).toBe(400);

    const zeroStockTake = await recordMovement(syrupId, {
      kind: 'stock_take',
      counted_quantity: '21.5',
      reason: 'No difference',
    });
    expect(zeroStockTake.movement).toBeNull();
    expect(zeroStockTake.item.on_hand).toBe('21.500');

    const zeroAdjustment = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-items/${syrupId}/movements`,
      headers: bearer(managerToken),
      payload: { kind: 'adjustment', quantity: '0', reason: 'Zero' },
    });
    expect(zeroAdjustment.statusCode).toBe(400);
  });

  it('flags low and negative stock and includes variance in the stock report', async () => {
    const low = await createStockItem({
      name: 'M9 Test Low Stock',
      base_unit: 'unit',
      opening_quantity: '0',
      reorder_level: '5',
    });
    expect(low.item).toMatchObject({ on_hand: '0.000', below_reorder: true, negative: false });
    expect(low.movement).toBeNull();

    const negative = await createStockItem({
      name: 'M9 Test Negative Stock',
      base_unit: 'g',
      opening_quantity: '1',
    });
    const negativeResult = await recordMovement(negative.item.id, {
      kind: 'adjustment',
      quantity: '-2',
      reason: 'Missing stock',
    });
    expect(negativeResult.item).toMatchObject({ on_hand: '-1.000', negative: true });

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/stock?${RANGE}`,
      headers: bearer(managerToken),
    });
    expect(response.statusCode).toBe(200);
    const report = response.json() as StockReport;
    expect(report.levels.find((row) => row.stock_item_id === low.item.id)).toMatchObject({
      below_reorder: true,
      negative: false,
    });
    expect(report.levels.find((row) => row.stock_item_id === negative.item.id)).toMatchObject({
      negative: true,
    });
    expect(report.variance.find((row) => row.stock_item_id === syrupId)).toMatchObject({
      wastage_qty: '1.250',
      adjustment_qty: '4.000',
    });
  });

  it('replaces product recipes and only accepts active stock items', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/api/v1/products/${MOJITO}/recipe`,
      headers: bearer(managerToken),
      payload: { items: [{ stock_item_id: syrupId, quantity: '30' }] },
    });
    expect(response.statusCode).toBe(200);
    const recipe = (response.json() as StockRecipeResult).recipe;
    expect(recipe).toMatchObject({
      product_id: MOJITO,
      product_name: 'Mojito',
      track_stock: true,
    });
    expect(recipe.items).toHaveLength(1);
    expect(recipe.items[0]).toMatchObject({
      stock_item_id: syrupId,
      stock_item_name: 'M9 Test Syrup',
      quantity: '30.000',
    });

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/products/${MOJITO}/recipe`,
      headers: bearer(managerToken),
    });
    expect(fetched.statusCode).toBe(200);
    expect((fetched.json() as StockRecipeResult).recipe.items).toHaveLength(1);

    const duplicate = await app.inject({
      method: 'PUT',
      url: `/api/v1/products/${MOJITO}/recipe`,
      headers: bearer(managerToken),
      payload: {
        items: [
          { stock_item_id: syrupId, quantity: '30' },
          { stock_item_id: syrupId, quantity: '10' },
        ],
      },
    });
    expect(duplicate.statusCode).toBe(400);

    const inactive = await createStockItem({
      name: 'M9 Test Archived',
      base_unit: 'unit',
    });
    const archived = await app.inject({
      method: 'PATCH',
      url: `/api/v1/stock-items/${inactive.item.id}`,
      headers: bearer(managerToken),
      payload: { active: false },
    });
    expect(archived.statusCode).toBe(200);

    const archivedRecipe = await app.inject({
      method: 'PUT',
      url: `/api/v1/products/${MOJITO}/recipe`,
      headers: bearer(managerToken),
      payload: { items: [{ stock_item_id: inactive.item.id, quantity: '1' }] },
    });
    expect(archivedRecipe.statusCode).toBe(400);

    const untracked = await app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: bearer(managerToken),
      payload: {
        category_id: CATEGORY,
        name: 'M9 Untracked Product',
        price: 1_000,
        track_stock: false,
      },
    });
    expect(untracked.statusCode).toBe(201);
    const untrackedId = (untracked.json() as { product: { id: string } }).product.id;
    const untrackedRecipe = await app.inject({
      method: 'PUT',
      url: `/api/v1/products/${untrackedId}/recipe`,
      headers: bearer(managerToken),
      payload: { items: [{ stock_item_id: syrupId, quantity: '1' }] },
    });
    expect(untrackedRecipe.statusCode).toBe(400);

    const audit = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/audit?${RANGE}&action=product.recipe_updated`,
      headers: bearer(managerToken),
    });
    expect(audit.statusCode).toBe(200);
    expect((audit.json() as AuditReport).rows.length).toBeGreaterThan(0);
  });

  it('deducts recipe stock on payment and returns it on a restocked refund', async () => {
    const before = await getStockItem(syrupId);
    const orderId = randomUUID();
    const lineId = randomUUID();
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/orders/sync',
      headers: bearer(cashierToken),
      payload: {
        order: {
          id: orderId,
          session_id: sessionId,
          table_id: null,
          tab_name: 'M9 stock sale',
          note: null,
          lines: [
            {
              id: lineId,
              product_id: MOJITO,
              qty: 2,
              discount_bp: 0,
              note: null,
            },
          ],
        },
        payments: [
          {
            id: randomUUID(),
            payment_method_id: CASH_METHOD,
            amount: 20_000,
          },
        ],
      },
    });
    expect(create.statusCode).toBe(200);
    saleOrder = (create.json() as SyncOrderResult).order;
    expect(saleOrder.status).toBe('paid');

    const afterSale = await getStockItem(syrupId);
    expect(Number(afterSale.on_hand)).toBeCloseTo(Number(before.on_hand) - 60, 3);
    const saleMovements = await movements(syrupId, '?limit=1');
    expect(saleMovements.movements[0]).toMatchObject({
      kind: 'sale',
      quantity: '-60.000',
      order_line_id: lineId,
    });

    const refund = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/refund`,
      headers: bearer(managerToken),
      payload: {
        id: randomUUID(),
        session_id: sessionId,
        payment_method_id: CASH_METHOD,
        reference: null,
        reason: 'Customer returned one mojito',
        lines: [{ original_line_id: lineId, qty: 1, restock: true }],
      },
    });
    expect(refund.statusCode).toBe(200);

    const afterRefund = await getStockItem(syrupId);
    expect(Number(afterRefund.on_hand)).toBeCloseTo(Number(afterSale.on_hand) + 30, 3);
    const refundMovements = await movements(syrupId, '?limit=1');
    expect(refundMovements.movements[0]).toMatchObject({
      kind: 'refund_return',
      quantity: '30.000',
    });
  });
});
