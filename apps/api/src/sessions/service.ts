import type {
  CashBreakdown,
  CashMovementInput,
  CashMovementSummary,
  ClosePreview,
  CloseSessionInput,
  CloseSessionResult,
  OpenOrderSummary,
  OpenSessionInput,
  RegisterSummary,
  SessionCashReconciliation,
  SessionOrderTotals,
  SessionPaymentMethodSummary,
  SessionPaymentReference,
  SessionReport,
  SessionSummary,
  SessionVoidedLine,
} from '@barpos/shared';
import { hasPermission, type Permission } from '../auth/permissions.js';
import type { AuthUser } from '../auth/types.js';
import { writeAudit } from '../audit.js';
import type { Database } from '../db/schema.js';
import { AppError } from '../errors.js';
import { sumUgx } from '@barpos/shared';
import { randomUUID } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

type Executor = Kysely<Database> | Transaction<Database>;

interface SessionRow {
  id: string;
  business_id: string;
  register_id: string;
  number: string;
  status: 'open' | 'closing' | 'closed';
  opened_by: string;
  closed_by: string | null;
  opened_at: Date;
  closed_at: Date | null;
  opening_cash: number;
  expected_cash: number | null;
  counted_cash: number | null;
  cash_difference: number | null;
  opening_note: string | null;
  closing_note: string | null;
  closing_report: unknown;
}

interface SessionSummaryRow {
  id: string;
  business_id: string;
  register_id: string;
  register_name: string;
  number: string;
  status: 'open' | 'closing' | 'closed';
  opened_by: string;
  opened_by_name: string;
  closed_by: string | null;
  closed_by_name: string | null;
  opened_at: Date;
  closed_at: Date | null;
  opening_cash: number;
  expected_cash: number | null;
  counted_cash: number | null;
  cash_difference: number | null;
  opening_note: string | null;
  closing_note: string | null;
}

interface CashMovementRow {
  id: string;
  business_id: string;
  session_id: string;
  kind: 'in' | 'out';
  amount: number;
  reason: string;
  created_by: string;
  created_by_name: string;
  created_at: Date;
}

interface OrderTotalsRow {
  paid_count: number;
  cancelled_count: number;
  refund_count: number;
  gross_sales: number;
  discounts: number;
  refunds: number;
  tax_total: number;
}

interface PaymentMethodRow {
  payment_method_id: string;
  name: string;
  kind: string;
  count: number;
  total: number;
}

interface PaymentReferenceRow {
  payment_method_id: string;
  reference: string;
  amount: number;
  receipt_no: string | null;
}

interface OpenOrderRow {
  id: string;
  receipt_no: string | null;
  tab_name: string | null;
  table_id: string | null;
  total: number;
  created_at: Date;
}

interface VoidedLineRow {
  order_id: string;
  receipt_no: string | null;
  line_id: string;
  name: string;
  qty: number;
  reason: string;
  voided_by_name: string | null;
  voided_at: Date;
}

function blankToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function toSummary(row: SessionSummaryRow): SessionSummary {
  return {
    id: row.id,
    business_id: row.business_id,
    register_id: row.register_id,
    register_name: row.register_name,
    number: row.number,
    status: row.status,
    opened_by: row.opened_by,
    opened_by_name: row.opened_by_name,
    closed_by: row.closed_by,
    closed_by_name: row.closed_by_name,
    opened_at: row.opened_at.toISOString(),
    closed_at: row.closed_at === null ? null : row.closed_at.toISOString(),
    opening_cash: row.opening_cash,
    expected_cash: row.expected_cash,
    counted_cash: row.counted_cash,
    cash_difference: row.cash_difference,
    opening_note: row.opening_note,
    closing_note: row.closing_note,
  };
}

function toCashMovement(row: CashMovementRow): CashMovementSummary {
  return {
    id: row.id,
    business_id: row.business_id,
    session_id: row.session_id,
    kind: row.kind,
    amount: row.amount,
    reason: row.reason,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at.toISOString(),
  };
}

function toOpenOrder(row: OpenOrderRow): OpenOrderSummary {
  return {
    id: row.id,
    receipt_no: row.receipt_no,
    tab_name: row.tab_name,
    table_id: row.table_id,
    total: row.total,
    created_at: row.created_at.toISOString(),
  };
}

async function loadSessionSummary(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<SessionSummary | null> {
  const row = await db
    .selectFrom('sessions as s')
    .innerJoin('registers as r', (join) =>
      join.onRef('r.business_id', '=', 's.business_id').onRef('r.id', '=', 's.register_id'),
    )
    .innerJoin('users as opener', (join) =>
      join.onRef('opener.business_id', '=', 's.business_id').onRef('opener.id', '=', 's.opened_by'),
    )
    .leftJoin('users as closer', (join) =>
      join.onRef('closer.business_id', '=', 's.business_id').onRef('closer.id', '=', 's.closed_by'),
    )
    .select([
      's.id',
      's.business_id',
      's.register_id',
      'r.name as register_name',
      's.number',
      's.status',
      's.opened_by',
      'opener.name as opened_by_name',
      's.closed_by',
      'closer.name as closed_by_name',
      's.opened_at',
      's.closed_at',
      's.opening_cash',
      's.expected_cash',
      's.counted_cash',
      's.cash_difference',
      's.opening_note',
      's.closing_note',
    ])
    .where('s.business_id', '=', businessId)
    .where('s.id', '=', sessionId)
    .executeTakeFirst();

  return row === undefined ? null : toSummary(row as SessionSummaryRow);
}

async function loadSessionRow(
  db: Executor,
  businessId: string,
  sessionId: string,
  forUpdate: boolean,
): Promise<SessionRow | null> {
  let query = db
    .selectFrom('sessions')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('id', '=', sessionId);

  if (forUpdate) {
    query = query.forUpdate();
  }

  const row = await query.executeTakeFirst();
  return row === undefined ? null : (row as SessionRow);
}

function assertSessionAccess(actor: AuthUser, openedBy: string, anyPermission: Permission): void {
  if (openedBy === actor.id) {
    return;
  }
  if (!hasPermission(actor.role, anyPermission)) {
    throw new AppError('FORBIDDEN', {
      message: 'You can only access your own session.',
    });
  }
}

async function nextSessionNumber(trx: Transaction<Database>, businessId: string): Promise<string> {
  await trx
    .insertInto('counters')
    .values({ business_id: businessId, name: 'session', next_value: 1 })
    .onConflict((conflict) => conflict.columns(['business_id', 'name']).doNothing())
    .execute();

  const counter = await trx
    .updateTable('counters')
    .set({ next_value: sql<number>`next_value + 1` })
    .where('business_id', '=', businessId)
    .where('name', '=', 'session')
    .returning(['next_value'])
    .executeTakeFirstOrThrow();

  return `S-${String(counter.next_value - 1).padStart(6, '0')}`;
}

async function loadOpenOrders(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<OpenOrderSummary[]> {
  const rows = await db
    .selectFrom('orders')
    .select(['id', 'receipt_no', 'tab_name', 'table_id', 'total', 'created_at'])
    .where('business_id', '=', businessId)
    .where('session_id', '=', sessionId)
    .where('status', '=', 'open')
    .orderBy('created_at')
    .execute();

  return (rows as OpenOrderRow[]).map(toOpenOrder);
}

async function loadCashMovements(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<CashMovementSummary[]> {
  const rows = await db
    .selectFrom('cash_movements as m')
    .innerJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'm.business_id').onRef('u.id', '=', 'm.created_by'),
    )
    .select([
      'm.id',
      'm.business_id',
      'm.session_id',
      'm.kind',
      'm.amount',
      'm.reason',
      'm.created_by',
      'u.name as created_by_name',
      'm.created_at',
    ])
    .where('m.business_id', '=', businessId)
    .where('m.session_id', '=', sessionId)
    .orderBy('m.created_at')
    .orderBy('m.id')
    .execute();

  return (rows as CashMovementRow[]).map(toCashMovement);
}

async function loadCashBreakdown(
  db: Executor,
  businessId: string,
  session: SessionRow,
): Promise<CashBreakdown> {
  const payments = await db
    .selectFrom('payments as p')
    .innerJoin('payment_methods as pm', (join) =>
      join.onRef('pm.business_id', '=', 'p.business_id').onRef('pm.id', '=', 'p.payment_method_id'),
    )
    .select(sql<number>`coalesce(sum(p.amount), 0)::bigint`.as('cash_payments'))
    .where('p.business_id', '=', businessId)
    .where('p.session_id', '=', session.id)
    .where('p.status', '=', 'confirmed')
    .where('pm.is_cash', '=', true)
    .executeTakeFirst();

  const movements = await db
    .selectFrom('cash_movements')
    .select([
      sql<number>`coalesce(sum(case when kind = 'in' then amount else 0 end), 0)::bigint`.as(
        'cash_in',
      ),
      sql<number>`coalesce(sum(case when kind = 'out' then amount else 0 end), 0)::bigint`.as(
        'cash_out',
      ),
    ])
    .where('business_id', '=', businessId)
    .where('session_id', '=', session.id)
    .executeTakeFirst();

  const cashPayments = payments?.cash_payments ?? 0;
  const cashIn = movements?.cash_in ?? 0;
  const cashOut = movements?.cash_out ?? 0;
  const expectedCash = sumUgx([session.opening_cash, cashPayments, cashIn, -cashOut]);

  return {
    opening_cash: session.opening_cash,
    cash_payments: cashPayments,
    cash_in: cashIn,
    cash_out: cashOut,
    expected_cash: expectedCash,
  };
}

async function loadOrderTotals(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<SessionOrderTotals> {
  const row = await db
    .selectFrom('orders')
    .select([
      sql<number>`count(*) filter (where status = 'paid')::int`.as('paid_count'),
      sql<number>`count(*) filter (where status = 'cancelled')::int`.as('cancelled_count'),
      sql<number>`
        count(*) filter (where status = 'paid' and refund_of_order_id is not null)::int
      `.as('refund_count'),
      sql<number>`
        coalesce(sum(total) filter (where status = 'paid' and refund_of_order_id is null), 0)::bigint
      `.as('gross_sales'),
      sql<number>`
        coalesce(sum(discount_total) filter (where status = 'paid'), 0)::bigint
      `.as('discounts'),
      sql<number>`
        coalesce(-sum(total) filter (where status = 'paid' and refund_of_order_id is not null), 0)::bigint
      `.as('refunds'),
      sql<number>`
        coalesce(sum(tax_total) filter (where status = 'paid'), 0)::bigint
      `.as('tax_total'),
    ])
    .where('business_id', '=', businessId)
    .where('session_id', '=', sessionId)
    .executeTakeFirst();

  const totals = row as OrderTotalsRow | undefined;
  const grossSales = totals?.gross_sales ?? 0;
  const refunds = totals?.refunds ?? 0;

  return {
    paid_count: totals?.paid_count ?? 0,
    cancelled_count: totals?.cancelled_count ?? 0,
    refund_count: totals?.refund_count ?? 0,
    gross_sales: grossSales,
    discounts: totals?.discounts ?? 0,
    refunds,
    net_sales: sumUgx([grossSales, -refunds]),
    tax_total: totals?.tax_total ?? 0,
  };
}

async function loadPaymentSummaries(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<SessionPaymentMethodSummary[]> {
  const rows = await db
    .selectFrom('payments as p')
    .innerJoin('payment_methods as pm', (join) =>
      join.onRef('pm.business_id', '=', 'p.business_id').onRef('pm.id', '=', 'p.payment_method_id'),
    )
    .select([
      'pm.id as payment_method_id',
      'pm.name',
      'pm.kind',
      'pm.sort_order',
      sql<number>`count(*)::int`.as('count'),
      sql<number>`coalesce(sum(p.amount), 0)::bigint`.as('total'),
    ])
    .where('p.business_id', '=', businessId)
    .where('p.session_id', '=', sessionId)
    .where('p.status', '=', 'confirmed')
    .groupBy(['pm.id', 'pm.name', 'pm.kind', 'pm.sort_order'])
    .orderBy('pm.sort_order')
    .orderBy('pm.name')
    .execute();

  const references = await db
    .selectFrom('payments as p')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'p.business_id').onRef('o.id', '=', 'p.order_id'),
    )
    .select(['p.payment_method_id', 'p.reference', 'p.amount', 'o.receipt_no'])
    .where('p.business_id', '=', businessId)
    .where('p.session_id', '=', sessionId)
    .where('p.status', '=', 'confirmed')
    .where('p.reference', 'is not', null)
    .orderBy('p.created_at')
    .execute();

  const referencesByMethod = new Map<string, SessionPaymentReference[]>();
  for (const reference of references as PaymentReferenceRow[]) {
    const list = referencesByMethod.get(reference.payment_method_id) ?? [];
    list.push({
      reference: reference.reference,
      amount: reference.amount,
      receipt_no: reference.receipt_no,
    });
    referencesByMethod.set(reference.payment_method_id, list);
  }

  return (rows as PaymentMethodRow[]).map((row) => ({
    payment_method_id: row.payment_method_id,
    name: row.name,
    kind: row.kind,
    count: row.count,
    total: row.total,
    references: referencesByMethod.get(row.payment_method_id) ?? [],
  }));
}

async function loadVoidedLines(
  db: Executor,
  businessId: string,
  sessionId: string,
): Promise<SessionVoidedLine[]> {
  const rows = await db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
    )
    .leftJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'l.business_id').onRef('u.id', '=', 'l.voided_by'),
    )
    .select([
      'o.id as order_id',
      'o.receipt_no',
      'l.id as line_id',
      'l.name_snapshot as name',
      'l.qty',
      'l.void_reason as reason',
      'u.name as voided_by_name',
      'l.voided_at',
    ])
    .where('l.business_id', '=', businessId)
    .where('o.session_id', '=', sessionId)
    .where('l.voided_at', 'is not', null)
    .orderBy('l.voided_at')
    .execute();

  return (rows as VoidedLineRow[]).map((row) => ({
    order_id: row.order_id,
    receipt_no: row.receipt_no,
    line_id: row.line_id,
    name: row.name,
    qty: row.qty,
    reason: row.reason,
    voided_by_name: row.voided_by_name ?? 'Unknown user',
    voided_at: row.voided_at.toISOString(),
  }));
}

function buildReport(
  session: SessionSummary,
  cash: CashBreakdown,
  countedCash: number,
  alertThreshold: number,
  orders: SessionOrderTotals,
  payments: SessionPaymentMethodSummary[],
  voidedLines: SessionVoidedLine[],
  openOrders: OpenOrderSummary[],
): SessionReport {
  const difference = sumUgx([countedCash, -cash.expected_cash]);
  const flagged = difference !== 0 && Math.abs(difference) >= alertThreshold;
  const reconciliation: SessionCashReconciliation = {
    ...cash,
    counted_cash: countedCash,
    cash_difference: difference,
    flagged,
    alert_threshold: alertThreshold,
  };

  return {
    session,
    cash: reconciliation,
    orders,
    payments,
    voided_lines: voidedLines,
    open_orders: openOrders,
    generated_at: new Date().toISOString(),
  };
}

export async function listRegisters(
  db: Kysely<Database>,
  businessId: string,
): Promise<RegisterSummary[]> {
  return db
    .selectFrom('registers')
    .select(['id', 'business_id', 'name', 'active'])
    .where('business_id', '=', businessId)
    .orderBy('name')
    .execute();
}

export async function openSession(
  db: Kysely<Database>,
  actor: AuthUser,
  input: OpenSessionInput,
): Promise<SessionSummary> {
  return db.transaction().execute(async (trx) => {
    const register = await trx
      .selectFrom('registers')
      .select(['id', 'name', 'active'])
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.register_id)
      .forUpdate()
      .executeTakeFirst();

    if (register === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Register not found.' });
    }
    if (!register.active) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'This register is archived and cannot be opened.',
      });
    }

    const existing = await trx
      .selectFrom('sessions')
      .select('id')
      .where('business_id', '=', actor.businessId)
      .where('register_id', '=', input.register_id)
      .where('status', 'in', ['open', 'closing'])
      .executeTakeFirst();

    if (existing !== undefined) {
      throw new AppError('SESSION_ALREADY_OPEN');
    }

    const number = await nextSessionNumber(trx, actor.businessId);
    const openingNote = blankToNull(input.opening_note);

    const inserted = await trx
      .insertInto('sessions')
      .values({
        business_id: actor.businessId,
        register_id: input.register_id,
        number,
        status: 'open',
        opened_by: actor.id,
        opening_cash: input.opening_cash,
        opening_note: openingNote,
      })
      .returning(['id'])
      .executeTakeFirstOrThrow();

    const session = await loadSessionSummary(trx, actor.businessId, inserted.id);
    if (session === null) {
      throw new AppError('INTERNAL');
    }

    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'session.opened',
      entityType: 'session',
      entityId: session.id,
      after: session,
      reason: openingNote,
    });

    return session;
  });
}

export async function getCurrentSession(
  db: Kysely<Database>,
  businessId: string,
  registerId: string,
): Promise<SessionSummary | null> {
  const register = await db
    .selectFrom('registers')
    .select('id')
    .where('business_id', '=', businessId)
    .where('id', '=', registerId)
    .executeTakeFirst();

  if (register === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Register not found.' });
  }

  const row = await db
    .selectFrom('sessions')
    .select('id')
    .where('business_id', '=', businessId)
    .where('register_id', '=', registerId)
    .where('status', 'in', ['open', 'closing'])
    .executeTakeFirst();

  return row === undefined ? null : loadSessionSummary(db, businessId, row.id);
}

export async function getClosePreview(
  db: Kysely<Database>,
  actor: AuthUser,
  sessionId: string,
): Promise<ClosePreview> {
  const sessionRow = await loadSessionRow(db, actor.businessId, sessionId, false);
  if (sessionRow === null) {
    throw new AppError('NOT_FOUND', { message: 'Session not found.' });
  }
  assertSessionAccess(actor, sessionRow.opened_by, 'session:close:any');
  if (sessionRow.status !== 'open') {
    throw new AppError('SESSION_CLOSED');
  }

  const summary = await loadSessionSummary(db, actor.businessId, sessionId);
  if (summary === null) {
    throw new AppError('NOT_FOUND', { message: 'Session not found.' });
  }

  const [cash, cashMovements, openOrders] = await Promise.all([
    loadCashBreakdown(db, actor.businessId, sessionRow),
    loadCashMovements(db, actor.businessId, sessionId),
    loadOpenOrders(db, actor.businessId, sessionId),
  ]);

  return {
    session: summary,
    cash,
    cash_movements: cashMovements,
    open_orders: openOrders,
    can_close: openOrders.length === 0,
  };
}

export async function addCashMovement(
  db: Kysely<Database>,
  actor: AuthUser,
  sessionId: string,
  input: CashMovementInput,
): Promise<CashMovementSummary> {
  return db.transaction().execute(async (trx) => {
    const session = await loadSessionRow(trx, actor.businessId, sessionId, true);
    if (session === null) {
      throw new AppError('NOT_FOUND', { message: 'Session not found.' });
    }
    assertSessionAccess(actor, session.opened_by, 'session:close:any');
    if (session.status !== 'open') {
      throw new AppError('SESSION_CLOSED');
    }

    const cashMethod = await trx
      .selectFrom('payment_methods')
      .select('id')
      .where('business_id', '=', actor.businessId)
      .where('is_cash', '=', true)
      .where('active', '=', true)
      .executeTakeFirst();

    if (cashMethod === undefined) {
      throw new AppError('CASH_METHOD_REQUIRED');
    }

    const reason = input.reason.trim();
    const id = input.id ?? randomUUID();

    if (input.id !== undefined) {
      const existing = await trx
        .selectFrom('cash_movements as m')
        .innerJoin('users as u', (join) =>
          join.onRef('u.business_id', '=', 'm.business_id').onRef('u.id', '=', 'm.created_by'),
        )
        .select([
          'm.id',
          'm.business_id',
          'm.session_id',
          'm.kind',
          'm.amount',
          'm.reason',
          'm.created_by',
          'u.name as created_by_name',
          'm.created_at',
        ])
        .where('m.business_id', '=', actor.businessId)
        .where('m.id', '=', input.id)
        .executeTakeFirst();

      if (existing !== undefined) {
        const row = existing as CashMovementRow;
        if (
          row.session_id !== sessionId ||
          row.kind !== input.kind ||
          row.amount !== input.amount ||
          row.reason !== reason
        ) {
          throw new AppError('VALIDATION_FAILED', {
            message: 'That cash movement id is already used for different data.',
          });
        }
        return toCashMovement(row);
      }
    }

    const inserted = await trx
      .insertInto('cash_movements')
      .values({
        id,
        business_id: actor.businessId,
        session_id: sessionId,
        kind: input.kind,
        amount: input.amount,
        reason,
        created_by: actor.id,
      })
      .returning(['id', 'created_at'])
      .executeTakeFirstOrThrow();

    const movement: CashMovementSummary = {
      id: inserted.id,
      business_id: actor.businessId,
      session_id: sessionId,
      kind: input.kind,
      amount: input.amount,
      reason,
      created_by: actor.id,
      created_by_name: actor.name,
      created_at: inserted.created_at.toISOString(),
    };

    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: input.kind === 'in' ? 'cash.in' : 'cash.out',
      entityType: 'cash_movement',
      entityId: movement.id,
      after: movement,
      reason,
    });

    return movement;
  });
}

export async function closeSession(
  db: Kysely<Database>,
  actor: AuthUser,
  sessionId: string,
  input: CloseSessionInput,
  alertThreshold: number,
): Promise<CloseSessionResult> {
  return db.transaction().execute(async (trx) => {
    const sessionRow = await loadSessionRow(trx, actor.businessId, sessionId, true);
    if (sessionRow === null) {
      throw new AppError('NOT_FOUND', { message: 'Session not found.' });
    }
    assertSessionAccess(actor, sessionRow.opened_by, 'session:close:any');
    if (sessionRow.status === 'closed') {
      throw new AppError('SESSION_CLOSED');
    }

    const openOrders = await loadOpenOrders(trx, actor.businessId, sessionId);
    if (openOrders.length > 0) {
      throw new AppError('OPEN_ORDERS_EXIST', {
        details: { open_orders: openOrders },
      });
    }

    const summary = await loadSessionSummary(trx, actor.businessId, sessionId);
    if (summary === null) {
      throw new AppError('NOT_FOUND', { message: 'Session not found.' });
    }

    const closingNote = blankToNull(input.closing_note);
    const closedAt = new Date();
    const cash = await loadCashBreakdown(trx, actor.businessId, sessionRow);
    const [orders, payments, voidedLines] = await Promise.all([
      loadOrderTotals(trx, actor.businessId, sessionId),
      loadPaymentSummaries(trx, actor.businessId, sessionId),
      loadVoidedLines(trx, actor.businessId, sessionId),
    ]);

    const closedSession: SessionSummary = {
      ...summary,
      status: 'closed',
      closed_by: actor.id,
      closed_by_name: actor.name,
      closed_at: closedAt.toISOString(),
      expected_cash: cash.expected_cash,
      counted_cash: input.counted_cash,
      cash_difference: sumUgx([input.counted_cash, -cash.expected_cash]),
      closing_note: closingNote,
    };

    const report = buildReport(
      closedSession,
      cash,
      input.counted_cash,
      alertThreshold,
      orders,
      payments,
      voidedLines,
      openOrders,
    );

    await trx
      .updateTable('sessions')
      .set({
        status: 'closed',
        closed_by: actor.id,
        closed_at: closedAt,
        expected_cash: cash.expected_cash,
        counted_cash: input.counted_cash,
        cash_difference: closedSession.cash_difference,
        closing_note: closingNote,
        closing_report: report,
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', sessionId)
      .execute();

    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'session.closed',
      entityType: 'session',
      entityId: sessionId,
      before: summary,
      after: closedSession,
      reason: closingNote,
    });

    return { session: closedSession, report };
  });
}

export async function getSessionReport(
  db: Kysely<Database>,
  actor: AuthUser,
  sessionId: string,
): Promise<SessionReport> {
  const row = await db
    .selectFrom('sessions')
    .select(['id', 'opened_by', 'status', 'closing_report'])
    .where('business_id', '=', actor.businessId)
    .where('id', '=', sessionId)
    .executeTakeFirst();

  if (row === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Session not found.' });
  }
  assertSessionAccess(actor, row.opened_by, 'session:report:any');

  if (row.status !== 'closed' || row.closing_report === null) {
    throw new AppError('NOT_FOUND', {
      message: 'The closing report is available after the session is closed.',
    });
  }

  return row.closing_report as SessionReport;
}
