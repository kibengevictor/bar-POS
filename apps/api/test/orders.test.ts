import { runMigrations, runSeed } from '@barpos/db';
import type {
  ApiErrorBody,
  MoveOrderResult,
  OpenOrdersResult,
  OrderSummary,
  SplitOrderResult,
  SessionSummary,
  SyncOrderResult,
  VoidOrderLineResult,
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
const MOMO_METHOD = '11111111-1111-4111-8111-111111111302';
const CLUB_BEER = '11111111-1111-4111-8111-111111111501';
const COCA_COLA = '11111111-1111-4111-8111-111111111508';
const CLUB_STOCK = '11111111-1111-4111-8111-111111111603';
const COKE_STOCK = '11111111-1111-4111-8111-111111111605';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface LoginBody {
  token: string;
  user: { id: string; name: string; role: string; max_discount_bp: number };
}

interface OrderLinePayload {
  id: string;
  product_id: string;
  qty: number;
  discount_bp?: number;
  note?: string | null;
}

interface PaymentPayload {
  id: string;
  payment_method_id: string;
  amount: number;
  reference?: string | null;
}

suite('orders and payments', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let cashierToken: string;
  let managerToken: string;
  let sessionId: string;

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

  async function login(username: string, password = DEMO_PASSWORD): Promise<LoginBody> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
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
        opening_note: 'Orders suite',
      },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { session: SessionSummary }).session;
  }

  function line(
    productId: string,
    qty: number,
    options: { id?: string; discount_bp?: number; note?: string | null } = {},
  ): OrderLinePayload {
    return {
      id: options.id ?? randomUUID(),
      product_id: productId,
      qty,
      discount_bp: options.discount_bp ?? 0,
      note: options.note ?? null,
    };
  }

  function orderPayload(
    lines: OrderLinePayload[],
    options: {
      id?: string;
      session_id?: string;
      table_id?: string | null;
      tab_name?: string | null;
      note?: string | null;
      version?: number;
    } = {},
  ): {
    id: string;
    session_id: string;
    table_id: string | null;
    tab_name: string | null;
    note: string | null;
    version?: number;
    lines: OrderLinePayload[];
  } {
    return {
      id: options.id ?? randomUUID(),
      session_id: options.session_id ?? sessionId,
      table_id: options.table_id ?? null,
      tab_name: options.tab_name ?? null,
      note: options.note ?? null,
      ...(options.version === undefined ? {} : { version: options.version }),
      lines,
    };
  }

  function payment(
    methodId: string,
    amount: number,
    reference: string | null = null,
  ): PaymentPayload {
    return { id: randomUUID(), payment_method_id: methodId, amount, reference };
  }

  async function sync(
    token: string,
    order: ReturnType<typeof orderPayload>,
    payments: PaymentPayload[] = [],
  ): Promise<{ statusCode: number; body: SyncOrderResult | ApiErrorBody }> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/orders/sync',
      headers: bearer(token),
      payload: { order, payments },
    });
    return {
      statusCode: response.statusCode,
      body: response.json() as SyncOrderResult | ApiErrorBody,
    };
  }

  async function createOrder(
    token: string,
    order: ReturnType<typeof orderPayload>,
    payments: PaymentPayload[] = [],
  ): Promise<OrderSummary> {
    const result = await sync(token, order, payments);
    expect(result.statusCode).toBeLessThan(300);
    return (result.body as SyncOrderResult).order;
  }

  it('creates an open order with server snapshots, line discounts and tax', async () => {
    const payload = orderPayload([line(CLUB_BEER, 2, { discount_bp: 500 }), line(COCA_COLA, 1)], {
      table_id: '11111111-1111-4111-8111-111111111801',
      tab_name: 'T1',
      note: 'Window table',
    });

    const result = await sync(cashierToken, payload);
    expect(result.statusCode).toBe(200);
    const order = (result.body as SyncOrderResult).order;
    expect(order).toMatchObject({
      status: 'open',
      receipt_no: null,
      table_name: 'T1',
      tab_name: 'T1',
      total: 9_600,
      tax_total: 1_464,
      discount_total: 400,
      paid_total: 0,
      change_total: 0,
      version: 1,
    });
    expect(order.lines).toHaveLength(2);
    expect(order.lines.find((item) => item.product_id === CLUB_BEER)).toMatchObject({
      name_snapshot: 'Club Beer',
      unit_price: 4_000,
      qty: 2,
      discount_bp: 500,
      line_total: 7_600,
      line_tax: 1_159,
    });

    const open = await app.inject({
      method: 'GET',
      url: `/api/v1/orders/open?session_id=${sessionId}`,
      headers: bearer(cashierToken),
    });
    expect(open.statusCode).toBe(200);
    expect((open.json() as OpenOrdersResult).orders.map((item) => item.id)).toContain(order.id);

    const stale = await sync(cashierToken, { ...payload, version: 99 });
    expect(stale.statusCode).toBe(409);
    expect((stale.body as ApiErrorBody).error.code).toBe('VERSION_CONFLICT');

    await cancel(cashierToken, order.id, 'Test cleanup');
  });

  it('records an overpaid cash sale, change, receipt and stock exactly once', async () => {
    const before = await stockLevel(CLUB_STOCK);
    const orderId = randomUUID();
    const payload = orderPayload([line(CLUB_BEER, 1)], { id: orderId });
    const cash = payment(CASH_METHOD, 5_000);

    const result = await sync(cashierToken, payload, [cash]);
    expect(result.statusCode).toBe(200);
    const paid = (result.body as SyncOrderResult).order;
    expect(paid).toMatchObject({
      status: 'paid',
      total: 4_000,
      paid_total: 4_000,
      change_total: 1_000,
      receipt_no: 'R-000001',
      tax_total: 610,
    });
    expect(paid.payments).toHaveLength(2);
    expect(paid.payments.find((item) => item.is_change)).toMatchObject({
      amount: -1_000,
      status: 'confirmed',
      payment_method_id: CASH_METHOD,
    });
    expect(await stockLevel(CLUB_STOCK)).toBe(before - 1);

    const retry = await sync(cashierToken, payload, [cash]);
    expect(retry.statusCode).toBe(200);
    expect((retry.body as SyncOrderResult).order).toMatchObject({
      status: 'paid',
      receipt_no: 'R-000001',
      paid_total: 4_000,
    });
    expect((retry.body as SyncOrderResult).order.payments).toHaveLength(2);
    expect(await stockLevel(CLUB_STOCK)).toBe(before - 1);

    const finalAttempt = await sync(cashierToken, {
      ...payload,
      lines: [line(CLUB_BEER, 3)],
    });
    expect(finalAttempt.statusCode).toBe(200);
    expect((finalAttempt.body as SyncOrderResult).order.total).toBe(4_000);
  });

  it('keeps partial payments open, locks lines, then completes the sale', async () => {
    const before = await stockLevel(COKE_STOCK);
    const payload = orderPayload([line(COCA_COLA, 2)]);
    const momo = payment(MOMO_METHOD, 1_500, 'MOMO-PARTIAL-1');

    const partial = await sync(cashierToken, payload, [momo]);
    expect(partial.statusCode).toBe(200);
    const open = (partial.body as SyncOrderResult).order;
    expect(open).toMatchObject({
      status: 'open',
      total: 4_000,
      paid_total: 1_500,
      receipt_no: null,
    });
    expect(await stockLevel(COKE_STOCK)).toBe(before);

    const locked = await sync(cashierToken, {
      ...payload,
      version: open.version,
      lines: [line(COCA_COLA, 3)],
    });
    expect(locked.statusCode).toBe(409);
    expect((locked.body as ApiErrorBody).error.code).toBe('ORDER_LOCKED');

    const cash = payment(CASH_METHOD, 2_500);
    const finished = await sync(cashierToken, { ...payload, version: open.version }, [cash]);
    expect(finished.statusCode).toBe(200);
    const paid = (finished.body as SyncOrderResult).order;
    expect(paid).toMatchObject({
      status: 'paid',
      total: 4_000,
      paid_total: 4_000,
      receipt_no: 'R-000002',
      change_total: 0,
    });
    expect(paid.payments).toHaveLength(2);
    expect(await stockLevel(COKE_STOCK)).toBe(before - 2);
  });

  it('enforces discount limits and payment references', async () => {
    const overLimit = await sync(
      cashierToken,
      orderPayload([line(CLUB_BEER, 1, { discount_bp: 1_500 })]),
    );
    expect(overLimit.statusCode).toBe(422);
    expect((overLimit.body as ApiErrorBody).error.code).toBe('DISCOUNT_LIMIT_EXCEEDED');

    const managerOrder = await createOrder(
      managerToken,
      orderPayload([line(CLUB_BEER, 1, { discount_bp: 1_500 })]),
    );
    expect(managerOrder.total).toBe(3_400);
    expect(managerOrder.discount_total).toBe(600);
    await cancel(managerToken, managerOrder.id, 'Test cleanup');

    const missingReference = await sync(cashierToken, orderPayload([line(COCA_COLA, 1)]), [
      payment(MOMO_METHOD, 2_000),
    ]);
    expect(missingReference.statusCode).toBe(400);

    const reference = `MOMO-UNIQUE-${randomUUID()}`;
    const first = await sync(cashierToken, orderPayload([line(COCA_COLA, 1)]), [
      payment(MOMO_METHOD, 2_000, reference),
    ]);
    expect(first.statusCode).toBe(200);

    const duplicate = await sync(cashierToken, orderPayload([line(COCA_COLA, 1)]), [
      payment(MOMO_METHOD, 2_000, reference),
    ]);
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.body as ApiErrorBody).error.code).toBe('DUPLICATE_REFERENCE');
  });

  it('cancels unpaid open orders and refuses to cancel paid ones', async () => {
    const open = await createOrder(cashierToken, orderPayload([line(CLUB_BEER, 1)]));
    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${open.id}/cancel`,
      headers: bearer(cashierToken),
      payload: { reason: 'Customer changed their mind' },
    });
    expect(cancelled.statusCode).toBe(200);
    expect((cancelled.json() as { order: OrderSummary }).order).toMatchObject({
      status: 'cancelled',
      cancel_reason: 'Customer changed their mind',
      version: 2,
    });

    const paid = await createOrder(cashierToken, orderPayload([line(CLUB_BEER, 1)]), [
      payment(CASH_METHOD, 4_000),
    ]);
    const refused = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${paid.id}/cancel`,
      headers: bearer(cashierToken),
      payload: { reason: 'Too late' },
    });
    expect(refused.statusCode).toBe(409);
    expect((refused.json() as ApiErrorBody).error.code).toBe('ORDER_FINAL');
  });

  it('refunds paid lines with stock return, receipt, lookup and idempotent retries', async () => {
    const before = await stockLevel(CLUB_STOCK);
    const original = await createOrder(
      managerToken,
      orderPayload([line(CLUB_BEER, 2)], { tab_name: 'Refund me' }),
      [payment(CASH_METHOD, 8_000)],
    );
    expect(original.status).toBe('paid');

    const originalLine = original.lines[0]!;
    const refundId = randomUUID();
    const payload = {
      id: refundId,
      session_id: sessionId,
      payment_method_id: CASH_METHOD,
      reference: null,
      reason: 'One bottle returned',
      lines: [{ original_line_id: originalLine.id, qty: 1, restock: true }],
    };

    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(cashierToken),
      payload,
    });
    expect(forbidden.statusCode).toBe(403);

    const refunded = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload,
    });
    expect(refunded.statusCode).toBe(200);
    const refund = (refunded.json() as { order: OrderSummary }).order;
    expect(refund).toMatchObject({
      id: refundId,
      status: 'paid',
      refund_of_order_id: original.id,
      total: -4_000,
      tax_total: -610,
      discount_total: 0,
      paid_total: -4_000,
      change_total: 0,
      version: 1,
    });
    expect(refund.receipt_no).not.toBeNull();
    expect(refund.receipt_no).not.toBe(original.receipt_no);
    expect(refund.lines).toHaveLength(1);
    expect(refund.lines[0]).toMatchObject({
      product_id: CLUB_BEER,
      qty: -1,
      line_total: -4_000,
      refunded_line_id: originalLine.id,
      refunded_qty: 0,
    });
    expect(refund.payments).toHaveLength(1);
    expect(refund.payments[0]).toMatchObject({
      payment_method_id: CASH_METHOD,
      amount: -4_000,
      is_change: false,
      status: 'confirmed',
    });
    expect(await stockLevel(CLUB_STOCK)).toBe(before - 1);

    const retry = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload,
    });
    expect(retry.statusCode).toBe(200);
    expect((retry.json() as { order: OrderSummary }).order.id).toBe(refundId);
    expect(await stockLevel(CLUB_STOCK)).toBe(before - 1);

    const lookup = await app.inject({
      method: 'GET',
      url: `/api/v1/orders/lookup?receipt_no=${encodeURIComponent(original.receipt_no!)}`,
      headers: bearer(managerToken),
    });
    expect(lookup.statusCode).toBe(200);
    const lookupOrder = (lookup.json() as { order: OrderSummary }).order;
    expect(lookupOrder.id).toBe(original.id);
    expect(lookupOrder.lines[0]?.refunded_qty).toBe(1);

    const tooMany = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload: {
        ...payload,
        id: randomUUID(),
        lines: [{ original_line_id: originalLine.id, qty: 2, restock: true }],
      },
    });
    expect(tooMany.statusCode).toBe(422);
    expect((tooMany.json() as ApiErrorBody).error.code).toBe('REFUND_EXCEEDS_SOLD');

    const refundOfRefund = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${refund.id}/refund`,
      headers: bearer(managerToken),
      payload: {
        ...payload,
        id: randomUUID(),
        lines: [{ original_line_id: refund.lines[0]!.id, qty: 1, restock: true }],
      },
    });
    expect(refundOfRefund.statusCode).toBe(409);
    expect((refundOfRefund.json() as ApiErrorBody).error.code).toBe('REFUND_NOT_ALLOWED');
  });

  it('refunds by mobile money without restocking and validates references', async () => {
    const before = await stockLevel(COKE_STOCK);
    const original = await createOrder(managerToken, orderPayload([line(COCA_COLA, 1)]), [
      payment(CASH_METHOD, 2_000),
    ]);
    const originalLine = original.lines[0]!;
    const refundId = randomUUID();
    const reference = `REFUND-MOMO-${randomUUID()}`;
    const payload = {
      id: refundId,
      session_id: sessionId,
      payment_method_id: MOMO_METHOD,
      reference,
      reason: 'Customer returned a warm bottle',
      lines: [{ original_line_id: originalLine.id, qty: 1, restock: false }],
    };

    const missingReference = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload: { ...payload, reference: null },
    });
    expect(missingReference.statusCode).toBe(400);

    const refunded = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload,
    });
    expect(refunded.statusCode).toBe(200);
    const refund = (refunded.json() as { order: OrderSummary }).order;
    expect(refund).toMatchObject({
      status: 'paid',
      refund_of_order_id: original.id,
      total: -2_000,
    });
    expect(refund.payments[0]).toMatchObject({
      payment_method_id: MOMO_METHOD,
      amount: -2_000,
      reference,
    });
    expect(await stockLevel(COKE_STOCK)).toBe(before - 1);

    const second = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${original.id}/refund`,
      headers: bearer(managerToken),
      payload: { ...payload, id: randomUUID(), reference: `REFUND-MOMO-${randomUUID()}` },
    });
    expect(second.statusCode).toBe(422);
    expect((second.json() as ApiErrorBody).error.code).toBe('REFUND_EXCEEDS_SOLD');
  });

  it('refuses to refund an unpaid order', async () => {
    const open = await createOrder(managerToken, orderPayload([line(CLUB_BEER, 1)]));
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${open.id}/refund`,
      headers: bearer(managerToken),
      payload: {
        id: randomUUID(),
        session_id: sessionId,
        payment_method_id: CASH_METHOD,
        reason: 'Not paid yet',
        lines: [{ original_line_id: open.lines[0]!.id, qty: 1, restock: true }],
      },
    });
    expect(result.statusCode).toBe(422);
    expect((result.json() as ApiErrorBody).error.code).toBe('ORDER_NOT_PAID');
    await cancel(managerToken, open.id, 'Test cleanup');
  });

  it('moves open orders between tables and tabs with manager permission', async () => {
    const payload = orderPayload([line(CLUB_BEER, 1)], {
      table_id: '11111111-1111-4111-8111-111111111801',
      tab_name: 'Move source',
    });
    const order = await createOrder(cashierToken, payload);

    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/move`,
      headers: bearer(cashierToken),
      payload: {
        table_id: '11111111-1111-4111-8111-111111111802',
        tab_name: 'Move target',
        version: order.version,
      },
    });
    expect(denied.statusCode).toBe(403);

    const moved = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/move`,
      headers: bearer(managerToken),
      payload: {
        table_id: '11111111-1111-4111-8111-111111111802',
        tab_name: 'Move target',
        version: order.version,
      },
    });
    expect(moved.statusCode).toBe(200);
    const movedOrder = (moved.json() as MoveOrderResult).order;
    expect(movedOrder).toMatchObject({
      table_name: 'T2',
      tab_name: 'Move target',
      total: 4_000,
      version: order.version + 1,
    });

    await cancel(managerToken, order.id, 'Move test cleanup');
  });

  it('merges open tabs and cancels the now-empty source order', async () => {
    const target = await createOrder(
      cashierToken,
      orderPayload([line(CLUB_BEER, 1)], { tab_name: 'Merge target' }),
    );
    const source = await createOrder(
      cashierToken,
      orderPayload([line(COCA_COLA, 2)], { tab_name: 'Merge source' }),
    );

    const merged = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${target.id}/merge`,
      headers: bearer(managerToken),
      payload: { source_order_id: source.id, version: target.version },
    });
    expect(merged.statusCode).toBe(200);
    const mergedOrder = (merged.json() as { order: OrderSummary }).order;
    expect(mergedOrder.lines).toHaveLength(2);
    expect(mergedOrder.total).toBe(target.total + source.total);
    expect(mergedOrder.version).toBe(target.version + 1);

    const sourceLookup = await app.inject({
      method: 'GET',
      url: `/api/v1/orders/${source.id}`,
      headers: bearer(managerToken),
    });
    const cancelledSource = (sourceLookup.json() as { order: OrderSummary }).order;
    expect(cancelledSource.status).toBe('cancelled');
    expect(cancelledSource.lines).toHaveLength(0);
    expect(cancelledSource.total).toBe(0);
    expect(cancelledSource.cancel_reason).toContain('Merged into');

    await cancel(managerToken, target.id, 'Merge test cleanup');
  });

  it('splits quantities to a new tab and stays idempotent on retry', async () => {
    const order = await createOrder(
      cashierToken,
      orderPayload([line(CLUB_BEER, 3)], { tab_name: 'Split source' }),
    );
    const splitId = randomUUID();
    const splitPayload = {
      id: splitId,
      table_id: '11111111-1111-4111-8111-111111111803',
      tab_name: 'Split target',
      version: order.version,
      lines: [{ line_id: order.lines[0]!.id, qty: 1 }],
    };

    const split = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/split`,
      headers: bearer(managerToken),
      payload: splitPayload,
    });
    expect(split.statusCode).toBe(200);
    const result = split.json() as SplitOrderResult;
    expect(result.order).toMatchObject({ total: 8_000, version: order.version + 1 });
    expect(result.order.lines[0]).toMatchObject({ qty: 2, line_total: 8_000 });
    expect(result.split_order).toMatchObject({
      id: splitId,
      table_name: 'T3',
      tab_name: 'Split target',
      total: 4_000,
      status: 'open',
    });
    expect(result.split_order.lines[0]).toMatchObject({ qty: 1, line_total: 4_000 });

    const retry = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/split`,
      headers: bearer(managerToken),
      payload: splitPayload,
    });
    expect(retry.statusCode).toBe(200);
    const retried = retry.json() as SplitOrderResult;
    expect(retried.order.version).toBe(order.version + 1);
    expect(retried.order.lines[0]?.qty).toBe(2);
    expect(retried.split_order.id).toBe(splitId);

    await cancel(managerToken, order.id, 'Split test cleanup');
    await cancel(managerToken, splitId, 'Split test cleanup');
  });

  it('voids sent lines only after manager PIN approval', async () => {
    const order = await createOrder(
      cashierToken,
      orderPayload([line(CLUB_BEER, 2)], { tab_name: 'Void source' }),
    );
    const lineId = order.lines[0]!.id;

    const missingApproval = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/lines/${lineId}/void`,
      headers: bearer(cashierToken),
      payload: { reason: 'Spilled' },
    });
    expect(missingApproval.statusCode).toBe(403);
    expect((missingApproval.json() as ApiErrorBody).error.code).toBe('APPROVAL_REQUIRED');

    const wrongPin = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/lines/${lineId}/void`,
      headers: bearer(cashierToken),
      payload: {
        reason: 'Spilled',
        approval: { username: 'manager', pin: '9999' },
      },
    });
    expect(wrongPin.statusCode).toBe(403);
    expect((wrongPin.json() as ApiErrorBody).error.code).toBe('APPROVAL_FAILED');

    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${order.id}/lines/${lineId}/void`,
      headers: bearer(cashierToken),
      payload: {
        reason: 'Spilled',
        approval: { username: 'manager', pin: '1234' },
      },
    });
    expect(approved.statusCode).toBe(200);
    const voided = (approved.json() as VoidOrderLineResult).order;
    expect(voided.total).toBe(0);
    expect(voided.discount_total).toBe(0);
    expect(voided.version).toBe(order.version + 1);
    expect(voided.lines[0]).toMatchObject({
      void_reason: 'Spilled',
      voided_by: '11111111-1111-4111-8111-111111111102',
      qty: 2,
    });

    await cancel(managerToken, order.id, 'Void test cleanup');
  });

  it('blocks session close while an order is open, then closes and rejects new sales', async () => {
    const open = await createOrder(cashierToken, orderPayload([line(CLUB_BEER, 1)]));

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/close`,
      headers: bearer(cashierToken),
      payload: { counted_cash: 100_000 },
    });
    expect(blocked.statusCode).toBe(409);
    expect((blocked.json() as ApiErrorBody).error.code).toBe('OPEN_ORDERS_EXIST');

    await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${open.id}/cancel`,
      headers: bearer(cashierToken),
      payload: { reason: 'Closing the register' },
    });

    const closed = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/close`,
      headers: bearer(cashierToken),
      payload: { counted_cash: 100_000 },
    });
    expect(closed.statusCode).toBe(200);

    const afterClose = await sync(cashierToken, orderPayload([line(CLUB_BEER, 1)]));
    expect(afterClose.statusCode).toBe(409);
    expect((afterClose.body as ApiErrorBody).error.code).toBe('SESSION_CLOSED');
  });

  async function cancel(token: string, orderId: string, reason: string): Promise<OrderSummary> {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderId}/cancel`,
      headers: bearer(token),
      payload: { reason },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { order: OrderSummary }).order;
  }

  async function stockLevel(stockItemId: string): Promise<number> {
    const result = await pool.query<{ on_hand: string }>(
      'SELECT on_hand FROM stock_items WHERE id = $1',
      [stockItemId],
    );
    return Number(result.rows[0]!.on_hand);
  }
});
