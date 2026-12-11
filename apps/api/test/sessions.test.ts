import { runMigrations, runSeed } from '@barpos/db';
import type {
  ApiErrorBody,
  CashMovementSummary,
  ClosePreview,
  CloseSessionResult,
  RegisterSummary,
  SessionReport,
  SessionSummary,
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
const DEMO_BUSINESS = '11111111-1111-4111-8111-111111111111';
const DEMO_REGISTER = '11111111-1111-4111-8111-111111111201';
const DEMO_CASHIER = '11111111-1111-4111-8111-111111111103';
const CASH_METHOD = '11111111-1111-4111-8111-111111111301';
const MOMO_METHOD = '11111111-1111-4111-8111-111111111302';
const DEMO_PRODUCT = '11111111-1111-4111-8111-111111111501';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface LoginBody {
  token: string;
  user: { id: string; name: string; role: string };
}

suite('sessions and cash', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let ownerToken: string;
  let managerToken: string;
  let cashierToken: string;
  let sessionId: string;
  let expectedCash: number;
  let countedCash: number;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    const config = testConfig({ databaseUrl: database!.url });
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });
    pool = new Pool({ connectionString: database!.url });

    ownerToken = (await login('owner')).token;
    managerToken = (await login('manager')).token;
    cashierToken = (await login('cashier')).token;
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

  async function openSession(
    token: string,
    registerId = DEMO_REGISTER,
    openingCash = 100_000,
  ): Promise<SessionSummary> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: bearer(token),
      payload: {
        register_id: registerId,
        opening_cash: openingCash,
        opening_note: 'Morning shift',
      },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { session: SessionSummary }).session;
  }

  async function preview(token: string, id: string): Promise<ClosePreview> {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${id}/close-preview`,
      headers: bearer(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as ClosePreview;
  }

  async function insertPaidOrder(input: {
    orderId: string;
    receiptNo: string;
    total: number;
    taxTotal: number;
    refundOf?: string;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO orders (
         id, business_id, session_id, register_id, receipt_no, status,
         total, tax_total, discount_total, paid_total, change_total,
         refund_of_order_id, created_by, paid_by, paid_at
       ) VALUES ($1, $2, $3, $4, $5, 'paid', $6, $7, 0, $6, 0, $8, $9, $9, now())`,
      [
        input.orderId,
        DEMO_BUSINESS,
        sessionId,
        DEMO_REGISTER,
        input.receiptNo,
        input.total,
        input.taxTotal,
        input.refundOf ?? null,
        DEMO_CASHIER,
      ],
    );
  }

  it('lists registers and opens exactly one session per register', async () => {
    const registers = await app.inject({
      method: 'GET',
      url: '/api/v1/registers',
      headers: bearer(cashierToken),
    });
    expect(registers.statusCode).toBe(200);
    const registerList = (registers.json() as { registers: RegisterSummary[] }).registers;
    expect(registerList).toContainEqual({
      id: DEMO_REGISTER,
      business_id: DEMO_BUSINESS,
      name: 'Main Bar',
      active: true,
    });

    const session = await openSession(cashierToken);
    sessionId = session.id;
    expect(session).toMatchObject({
      register_id: DEMO_REGISTER,
      register_name: 'Main Bar',
      number: 'S-000001',
      status: 'open',
      opening_cash: 100_000,
      opening_note: 'Morning shift',
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: bearer(managerToken),
      payload: { register_id: DEMO_REGISTER, opening_cash: 5_000 },
    });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as ApiErrorBody).error.code).toBe('SESSION_ALREADY_OPEN');

    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/current?register_id=${DEMO_REGISTER}`,
      headers: bearer(cashierToken),
    });
    expect(current.statusCode).toBe(200);
    expect((current.json() as { session: SessionSummary }).session.id).toBe(sessionId);
  });

  it('rejects registers from another business', async () => {
    const foreign = await pool.query<{ business_id: string; register_id: string }>(
      `WITH new_business AS (
         INSERT INTO businesses (name) VALUES ('Other Bar') RETURNING id
       ), new_register AS (
         INSERT INTO registers (business_id, name)
         SELECT id, 'Other Register' FROM new_business
         RETURNING id, business_id
       )
       SELECT business_id, id AS register_id FROM new_register`,
    );
    const foreignRegister = foreign.rows[0]!.register_id;

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: bearer(cashierToken),
      payload: { register_id: foreignRegister, opening_cash: 1_000 },
    });

    expect(response.statusCode).toBe(404);
    expect((response.json() as ApiErrorBody).error.code).toBe('NOT_FOUND');
  });

  it('records cash in and out and includes them in expected cash', async () => {
    const cashIn = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/cash-movements`,
      headers: bearer(cashierToken),
      payload: { kind: 'in', amount: 5_000, reason: 'Change from the safe' },
    });
    expect(cashIn.statusCode).toBe(201);
    expect((cashIn.json() as { movement: CashMovementSummary }).movement).toMatchObject({
      session_id: sessionId,
      kind: 'in',
      amount: 5_000,
      reason: 'Change from the safe',
    });

    const cashOut = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/cash-movements`,
      headers: bearer(cashierToken),
      payload: { kind: 'out', amount: 3_000, reason: 'Ice' },
    });
    expect(cashOut.statusCode).toBe(201);

    const managerPreview = await preview(managerToken, sessionId);
    expect(managerPreview.cash).toEqual({
      opening_cash: 100_000,
      cash_payments: 0,
      cash_in: 5_000,
      cash_out: 3_000,
      expected_cash: 102_000,
    });
    expect(managerPreview.cash_movements).toHaveLength(2);
    expect(managerPreview.can_close).toBe(true);

    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/cash-movements`,
      headers: bearer(cashierToken),
      payload: { kind: 'out', amount: 0, reason: '' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('blocks close while an order is open, then closes with a flagged cash difference', async () => {
    const openOrderId = randomUUID();
    await pool.query(
      `INSERT INTO orders (id, business_id, session_id, register_id, status, created_by)
       VALUES ($1, $2, $3, $4, 'open', $5)`,
      [openOrderId, DEMO_BUSINESS, sessionId, DEMO_REGISTER, DEMO_CASHIER],
    );

    const blockedPreview = await preview(cashierToken, sessionId);
    expect(blockedPreview.can_close).toBe(false);
    expect(blockedPreview.open_orders).toHaveLength(1);

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/close`,
      headers: bearer(cashierToken),
      payload: { counted_cash: 100_000 },
    });
    expect(blocked.statusCode).toBe(409);
    expect((blocked.json() as ApiErrorBody).error.code).toBe('OPEN_ORDERS_EXIST');

    await pool.query(
      `UPDATE orders
          SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'Test cancellation'
        WHERE id = $1`,
      [openOrderId],
    );

    const mainOrder = randomUUID();
    await insertPaidOrder({
      orderId: mainOrder,
      receiptNo: 'TEST-0001',
      total: 18_000,
      taxTotal: 1_500,
    });
    await pool.query(
      `INSERT INTO payments (id, business_id, order_id, session_id, payment_method_id, amount, is_change, created_by)
       VALUES ($1, $2, $3, $4, $5, 20_000, false, $6),
              ($7, $2, $3, $4, $5, -2_000, true, $6)`,
      [randomUUID(), DEMO_BUSINESS, mainOrder, sessionId, CASH_METHOD, DEMO_CASHIER, randomUUID()],
    );

    const momoOrder = randomUUID();
    await insertPaidOrder({
      orderId: momoOrder,
      receiptNo: 'TEST-0002',
      total: 5_000,
      taxTotal: 500,
    });
    await pool.query(
      `INSERT INTO payments (
         id, business_id, order_id, session_id, payment_method_id, amount, reference, created_by
       ) VALUES ($1, $2, $3, $4, $5, 5_000, 'TEST-MOMO-1', $6)`,
      [randomUUID(), DEMO_BUSINESS, momoOrder, sessionId, MOMO_METHOD, DEMO_CASHIER],
    );

    const refundOrder = randomUUID();
    await insertPaidOrder({
      orderId: refundOrder,
      receiptNo: 'TEST-0003',
      total: -4_000,
      taxTotal: -300,
      refundOf: mainOrder,
    });
    await pool.query(
      `INSERT INTO payments (id, business_id, order_id, session_id, payment_method_id, amount, created_by)
       VALUES ($1, $2, $3, $4, $5, -4_000, $6)`,
      [randomUUID(), DEMO_BUSINESS, refundOrder, sessionId, CASH_METHOD, DEMO_CASHIER],
    );

    await pool.query(
      `INSERT INTO order_lines (
         id, business_id, order_id, product_id, name_snapshot, unit_price, qty,
         discount_bp, tax_rate_bp, line_total, line_tax, sent_at, voided_at, voided_by, void_reason
       ) VALUES ($1, $2, $3, $4, 'Club Beer', 4_000, 1, 0, 1_800, 0, 0, now(), now(), $5, 'Spilled')`,
      [randomUUID(), DEMO_BUSINESS, mainOrder, DEMO_PRODUCT, DEMO_CASHIER],
    );

    const reportBeforeClose = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${sessionId}/report`,
      headers: bearer(cashierToken),
    });
    expect(reportBeforeClose.statusCode).toBe(404);

    const readyPreview = await preview(cashierToken, sessionId);
    expectedCash = 116_000;
    countedCash = 114_000;
    expect(readyPreview.cash.expected_cash).toBe(expectedCash);
    expect(readyPreview.open_orders).toHaveLength(0);

    const closeResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/close`,
      headers: bearer(cashierToken),
      payload: { counted_cash: countedCash, closing_note: 'End of shift' },
    });
    expect(closeResponse.statusCode).toBe(200);
    const result = closeResponse.json() as CloseSessionResult;
    expect(result.session).toMatchObject({
      status: 'closed',
      expected_cash: expectedCash,
      counted_cash: countedCash,
      cash_difference: -2_000,
      closing_note: 'End of shift',
    });
    expect(result.report.cash).toMatchObject({
      cash_payments: 14_000,
      cash_in: 5_000,
      cash_out: 3_000,
      expected_cash: expectedCash,
      counted_cash: countedCash,
      cash_difference: -2_000,
      flagged: true,
      alert_threshold: 2_000,
    });
    expect(result.report.orders).toEqual({
      paid_count: 3,
      cancelled_count: 1,
      refund_count: 1,
      gross_sales: 23_000,
      discounts: 0,
      refunds: 4_000,
      net_sales: 19_000,
      tax_total: 1_700,
    });
    expect(result.report.payments).toHaveLength(2);
    expect(result.report.payments[0]).toMatchObject({
      name: 'Cash',
      count: 3,
      total: 14_000,
    });
    expect(result.report.payments[1]).toMatchObject({
      name: 'MTN MoMo',
      count: 1,
      total: 5_000,
      references: [{ reference: 'TEST-MOMO-1', amount: 5_000, receipt_no: 'TEST-0002' }],
    });
    expect(result.report.voided_lines).toHaveLength(1);
    expect(result.report.voided_lines[0]).toMatchObject({
      name: 'Club Beer',
      qty: 1,
      reason: 'Spilled',
      voided_by_name: 'Demo Cashier',
    });

    const stored = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${sessionId}/report`,
      headers: bearer(managerToken),
    });
    expect(stored.statusCode).toBe(200);
    expect((stored.json() as { report: SessionReport }).report).toEqual(result.report);
  });

  it('keeps closed sessions read-only and restricts cashiers to their own reports', async () => {
    const movement = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/cash-movements`,
      headers: bearer(cashierToken),
      payload: { kind: 'in', amount: 1_000, reason: 'Too late' },
    });
    expect(movement.statusCode).toBe(409);
    expect((movement.json() as ApiErrorBody).error.code).toBe('SESSION_CLOSED');

    const previewAfterClose = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/close-preview`,
      headers: bearer(cashierToken),
    });
    expect(previewAfterClose.statusCode).toBe(409);
    expect((previewAfterClose.json() as ApiErrorBody).error.code).toBe('SESSION_CLOSED');

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: bearer(ownerToken),
      payload: {
        name: 'Second Cashier',
        username: 'second-cashier',
        password: 'second-cashier-password',
        role: 'cashier',
      },
    });
    expect(created.statusCode).toBe(201);
    const secondToken = (await login('second-cashier', 'second-cashier-password')).token;

    const denied = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${sessionId}/report`,
      headers: bearer(secondToken),
    });
    expect(denied.statusCode).toBe(403);
    expect((denied.json() as ApiErrorBody).error.code).toBe('FORBIDDEN');

    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/current?register_id=${DEMO_REGISTER}`,
      headers: bearer(cashierToken),
    });
    expect(current.statusCode).toBe(200);
    expect((current.json() as { session: SessionSummary | null }).session).toBeNull();

    const reopened = await openSession(cashierToken, DEMO_REGISTER, countedCash);
    expect(reopened.number).toBe('S-000002');
    expect(reopened.opening_cash).toBe(countedCash);

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE business_id = $1 AND action IN ('session.closed', 'cash.in', 'cash.out')
        ORDER BY created_at`,
      [DEMO_BUSINESS],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(
      expect.arrayContaining(['cash.in', 'cash.out', 'session.closed']),
    );
  });

  it('allows only one of two concurrent opens on the same register', async () => {
    const register = await pool.query<{ id: string }>(
      `INSERT INTO registers (business_id, name) VALUES ($1, 'Concurrent Register') RETURNING id`,
      [DEMO_BUSINESS],
    );
    const registerId = register.rows[0]!.id;

    const [first, second] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        headers: bearer(cashierToken),
        payload: { register_id: registerId, opening_cash: 1_000 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        headers: bearer(cashierToken),
        payload: { register_id: registerId, opening_cash: 1_000 },
      }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
  });
});
