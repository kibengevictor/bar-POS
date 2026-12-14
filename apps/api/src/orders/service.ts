import {
  calcLine,
  sumUgx,
  type CancelOrderInput,
  type MergeOrdersInput,
  type MoveOrderInput,
  type OpenOrdersQuery,
  type OrderLineInput,
  type OrderLineSummary,
  type OrderPaymentSummary,
  type OrderStatus,
  type OrderSummary,
  type RefundOrderInput,
  type SplitOrderInput,
  type SplitOrderResult,
  type SyncOrderInput,
  type VoidOrderLineInput,
} from '@barpos/shared';
import { randomUUID } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import { writeAudit } from '../audit.js';
import { approveWithPin } from '../auth/service.js';
import { hasPermission } from '../auth/permissions.js';
import type { AuthUser } from '../auth/types.js';
import type { Config } from '../config.js';
import type { Database } from '../db/schema.js';
import { AppError } from '../errors.js';

type Executor = Kysely<Database> | Transaction<Database>;

interface OrderRow {
  id: string;
  business_id: string;
  session_id: string;
  register_id: string;
  receipt_no: string | null;
  status: OrderStatus;
  table_id: string | null;
  tab_name: string | null;
  note: string | null;
  total: number;
  tax_total: number;
  discount_total: number;
  paid_total: number;
  change_total: number;
  refund_of_order_id: string | null;
  created_by: string;
  paid_by: string | null;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  version: number;
}

interface OrderDetailRow extends OrderRow {
  session_number: string;
  register_name: string;
  table_name: string | null;
  created_by_name: string;
  paid_by_name: string | null;
}

interface OrderLineRow {
  id: string;
  order_id: string;
  product_id: string;
  name_snapshot: string;
  unit_price: number;
  qty: number;
  discount_bp: number;
  tax_rate_bp: number;
  line_total: number;
  line_tax: number;
  note: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
  refunded_line_id: string | null;
}

interface OrderPaymentRow {
  id: string;
  payment_method_id: string;
  payment_method_name: string;
  payment_method_kind: 'cash' | 'mobile_money' | 'card' | 'other';
  amount: number;
  is_change: boolean;
  reference: string | null;
  status: 'pending' | 'confirmed' | 'failed';
  created_by: string;
  created_by_name: string;
  created_at: Date;
}

interface ProductRow {
  id: string;
  name: string;
  price: number;
  tax_rate_bp: number;
  active: boolean;
}

interface PaymentMethodRow {
  id: string;
  name: string;
  kind: 'cash' | 'mobile_money' | 'card' | 'other';
  is_cash: boolean;
  requires_reference: boolean;
  active: boolean;
}

interface PgError {
  code?: string | undefined;
  constraint?: string | undefined;
}

function asPgError(error: unknown): PgError | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const candidate = error as { code?: unknown; constraint?: unknown };
    return {
      code: typeof candidate.code === 'string' ? candidate.code : undefined,
      constraint: typeof candidate.constraint === 'string' ? candidate.constraint : undefined,
    };
  }
  return null;
}

function mapPaymentError(error: unknown): never {
  const pg = asPgError(error);
  if (pg?.code === '23505' && pg.constraint === 'payments_reference_confirmed_uq') {
    throw new AppError('DUPLICATE_REFERENCE');
  }
  if (pg?.code === '23514') {
    throw new AppError('VALIDATION_FAILED');
  }
  throw error;
}

function blankToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function toLine(row: OrderLineRow, refundedQty = 0): OrderLineSummary {
  return {
    id: row.id,
    order_id: row.order_id,
    product_id: row.product_id,
    name_snapshot: row.name_snapshot,
    unit_price: row.unit_price,
    qty: row.qty,
    discount_bp: row.discount_bp,
    tax_rate_bp: row.tax_rate_bp,
    line_total: row.line_total,
    line_tax: row.line_tax,
    note: row.note,
    voided_at: row.voided_at === null ? null : row.voided_at.toISOString(),
    voided_by: row.voided_by,
    void_reason: row.void_reason,
    refunded_line_id: row.refunded_line_id,
    refunded_qty: refundedQty,
  };
}

function toPayment(row: OrderPaymentRow): OrderPaymentSummary {
  return {
    id: row.id,
    payment_method_id: row.payment_method_id,
    payment_method_name: row.payment_method_name,
    payment_method_kind: row.payment_method_kind,
    amount: row.amount,
    is_change: row.is_change,
    reference: row.reference,
    status: row.status,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at.toISOString(),
  };
}

async function loadOrderDetail(
  db: Executor,
  businessId: string,
  orderId: string,
): Promise<OrderSummary> {
  const row = await db
    .selectFrom('orders as o')
    .innerJoin('sessions as s', (join) =>
      join.onRef('s.business_id', '=', 'o.business_id').onRef('s.id', '=', 'o.session_id'),
    )
    .innerJoin('registers as r', (join) =>
      join.onRef('r.business_id', '=', 'o.business_id').onRef('r.id', '=', 'o.register_id'),
    )
    .innerJoin('users as creator', (join) =>
      join
        .onRef('creator.business_id', '=', 'o.business_id')
        .onRef('creator.id', '=', 'o.created_by'),
    )
    .leftJoin('users as payer', (join) =>
      join.onRef('payer.business_id', '=', 'o.business_id').onRef('payer.id', '=', 'o.paid_by'),
    )
    .leftJoin('tables as t', (join) =>
      join.onRef('t.business_id', '=', 'o.business_id').onRef('t.id', '=', 'o.table_id'),
    )
    .select([
      'o.id',
      'o.business_id',
      'o.session_id',
      's.number as session_number',
      'o.register_id',
      'r.name as register_name',
      'o.receipt_no',
      'o.status',
      'o.table_id',
      't.name as table_name',
      'o.tab_name',
      'o.note',
      'o.total',
      'o.tax_total',
      'o.discount_total',
      'o.paid_total',
      'o.change_total',
      'o.refund_of_order_id',
      'o.created_by',
      'creator.name as created_by_name',
      'o.paid_by',
      'payer.name as paid_by_name',
      'o.created_at',
      'o.paid_at',
      'o.cancelled_at',
      'o.cancel_reason',
      'o.version',
    ])
    .where('o.business_id', '=', businessId)
    .where('o.id', '=', orderId)
    .executeTakeFirst();

  if (row === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Order not found.' });
  }

  const detail = row as OrderDetailRow;
  const [lines, payments] = await Promise.all([
    db
      .selectFrom('order_lines')
      .selectAll()
      .where('business_id', '=', businessId)
      .where('order_id', '=', orderId)
      .orderBy('id')
      .execute(),
    db
      .selectFrom('payments as p')
      .innerJoin('payment_methods as pm', (join) =>
        join
          .onRef('pm.business_id', '=', 'p.business_id')
          .onRef('pm.id', '=', 'p.payment_method_id'),
      )
      .innerJoin('users as u', (join) =>
        join.onRef('u.business_id', '=', 'p.business_id').onRef('u.id', '=', 'p.created_by'),
      )
      .select([
        'p.id',
        'p.payment_method_id',
        'pm.name as payment_method_name',
        'pm.kind as payment_method_kind',
        'p.amount',
        'p.is_change',
        'p.reference',
        'p.status',
        'p.created_by',
        'u.name as created_by_name',
        'p.created_at',
      ])
      .where('p.business_id', '=', businessId)
      .where('p.order_id', '=', orderId)
      .orderBy('p.created_at')
      .orderBy('p.id')
      .execute(),
  ]);

  const lineRows = lines as OrderLineRow[];
  const refundedByLine = new Map<string, number>();
  if (lineRows.length > 0) {
    const refundedRows = await db
      .selectFrom('order_lines')
      .select(['refunded_line_id', sql<number>`coalesce(-sum(qty), 0)::int`.as('refunded_qty')])
      .where('business_id', '=', businessId)
      .where(
        'refunded_line_id',
        'in',
        lineRows.map((line) => line.id),
      )
      .where('voided_at', 'is', null)
      .groupBy('refunded_line_id')
      .execute();
    for (const refunded of refundedRows) {
      if (refunded.refunded_line_id !== null) {
        refundedByLine.set(refunded.refunded_line_id, refunded.refunded_qty);
      }
    }
  }

  return {
    id: detail.id,
    business_id: detail.business_id,
    session_id: detail.session_id,
    session_number: detail.session_number,
    register_id: detail.register_id,
    register_name: detail.register_name,
    receipt_no: detail.receipt_no,
    status: detail.status,
    table_id: detail.table_id,
    table_name: detail.table_name,
    tab_name: detail.tab_name,
    note: detail.note,
    total: detail.total,
    tax_total: detail.tax_total,
    discount_total: detail.discount_total,
    paid_total: detail.paid_total,
    change_total: detail.change_total,
    refund_of_order_id: detail.refund_of_order_id,
    created_by: detail.created_by,
    created_by_name: detail.created_by_name,
    paid_by: detail.paid_by,
    paid_by_name: detail.paid_by_name,
    created_at: detail.created_at.toISOString(),
    paid_at: detail.paid_at === null ? null : detail.paid_at.toISOString(),
    cancelled_at: detail.cancelled_at === null ? null : detail.cancelled_at.toISOString(),
    cancel_reason: detail.cancel_reason,
    version: detail.version,
    lines: lineRows.map((line) => toLine(line, refundedByLine.get(line.id) ?? 0)),
    payments: (payments as OrderPaymentRow[]).map(toPayment),
  };
}

async function nextReceiptNumber(trx: Transaction<Database>, businessId: string): Promise<string> {
  await trx
    .insertInto('counters')
    .values({ business_id: businessId, name: 'receipt', next_value: 1 })
    .onConflict((conflict) => conflict.columns(['business_id', 'name']).doNothing())
    .execute();

  const counter = await trx
    .updateTable('counters')
    .set({ next_value: sql<number>`next_value + 1` })
    .where('business_id', '=', businessId)
    .where('name', '=', 'receipt')
    .returning(['next_value'])
    .executeTakeFirstOrThrow();

  return `R-${String(counter.next_value - 1).padStart(6, '0')}`;
}

function normalizePaymentReference(value: string | null | undefined): string | null {
  return blankToNull(value);
}

function sameLine(existing: OrderLineRow, input: OrderLineInput): boolean {
  return (
    existing.product_id === input.product_id &&
    existing.qty === input.qty &&
    existing.discount_bp === input.discount_bp &&
    blankToNull(existing.note) === blankToNull(input.note)
  );
}

function lineTotals(
  unitPrice: number,
  qty: number,
  discountBp: number,
  taxRateBp: number,
): { lineTotal: number; lineTax: number; discount: number } {
  const result = calcLine({
    unitPrice,
    qty,
    discountBp,
    taxRateBp,
  });
  return {
    lineTotal: result.lineTotal,
    lineTax: result.lineTax,
    discount: unitPrice * qty - result.lineTotal,
  };
}

async function loadPaymentMethods(
  db: Executor,
  businessId: string,
  ids: string[],
): Promise<Map<string, PaymentMethodRow>> {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db
    .selectFrom('payment_methods')
    .select(['id', 'name', 'kind', 'is_cash', 'requires_reference', 'active'])
    .where('business_id', '=', businessId)
    .where('id', 'in', ids)
    .execute();
  return new Map((rows as PaymentMethodRow[]).map((row) => [row.id, row]));
}

async function loadRegisterMethodMap(
  db: Executor,
  businessId: string,
  registerId: string,
): Promise<Map<string, boolean>> {
  const rows = await db
    .selectFrom('register_payment_methods')
    .select(['payment_method_id', 'enabled'])
    .where('business_id', '=', businessId)
    .where('register_id', '=', registerId)
    .execute();
  return new Map(rows.map((row) => [row.payment_method_id, row.enabled]));
}

function assertMethodAvailable(
  method: PaymentMethodRow | undefined,
  mappings: Map<string, boolean>,
  methodId: string,
): PaymentMethodRow {
  if (method === undefined || !method.active) {
    throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  }
  if (mappings.size > 0 && mappings.get(methodId) !== true) {
    throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  }
  return method;
}

async function findCashMethod(
  db: Executor,
  businessId: string,
  registerId: string,
): Promise<PaymentMethodRow> {
  const method = await db
    .selectFrom('payment_methods')
    .select(['id', 'name', 'kind', 'is_cash', 'requires_reference', 'active'])
    .where('business_id', '=', businessId)
    .where('is_cash', '=', true)
    .where('active', '=', true)
    .executeTakeFirst();

  if (method === undefined) {
    throw new AppError('CASH_METHOD_REQUIRED');
  }
  const mappings = await loadRegisterMethodMap(db, businessId, registerId);
  return assertMethodAvailable(method as PaymentMethodRow, mappings, method.id);
}

async function deductStock(
  trx: Transaction<Database>,
  businessId: string,
  actorId: string,
  orderId: string,
): Promise<void> {
  const lines = await trx
    .selectFrom('order_lines')
    .select(['id', 'product_id', 'qty'])
    .where('business_id', '=', businessId)
    .where('order_id', '=', orderId)
    .where('voided_at', 'is', null)
    .where('qty', '>', 0)
    .execute();

  for (const line of lines) {
    const recipes = await trx
      .selectFrom('recipe_items')
      .select(['stock_item_id', 'quantity'])
      .where('business_id', '=', businessId)
      .where('product_id', '=', line.product_id)
      .execute();

    for (const recipe of recipes) {
      const quantity = Number(recipe.quantity) * line.qty;
      if (quantity <= 0) {
        continue;
      }
      await trx
        .insertInto('stock_movements')
        .values({
          business_id: businessId,
          stock_item_id: recipe.stock_item_id,
          kind: 'sale',
          quantity: String(-quantity),
          order_line_id: line.id,
          reason: 'Sale',
          created_by: actorId,
        })
        .execute();

      await trx
        .updateTable('stock_items')
        .set({ on_hand: sql<string>`on_hand - ${quantity}` })
        .where('business_id', '=', businessId)
        .where('id', '=', recipe.stock_item_id)
        .execute();
    }
  }
}

export async function syncOrder(
  db: Kysely<Database>,
  actor: AuthUser,
  input: SyncOrderInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    const session = await trx
      .selectFrom('sessions')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.order.session_id)
      .forUpdate()
      .executeTakeFirst();

    if (session === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Session not found.' });
    }
    if (session.status !== 'open') {
      throw new AppError('SESSION_CLOSED');
    }

    const existing = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.order.id)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (existing !== undefined && existing.session_id !== input.order.session_id) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'That order belongs to a different session.',
      });
    }

    if (existing !== undefined && existing.status !== 'open') {
      return loadOrderDetail(trx, actor.businessId, existing.id);
    }

    if (
      existing !== undefined &&
      input.order.version !== undefined &&
      input.order.version !== existing.version
    ) {
      throw new AppError('VERSION_CONFLICT');
    }

    if (
      input.order.table_id !== undefined &&
      input.order.table_id !== null &&
      input.order.table_id !== existing?.table_id
    ) {
      const table = await trx
        .selectFrom('tables')
        .select('id')
        .where('business_id', '=', actor.businessId)
        .where('id', '=', input.order.table_id)
        .where('active', '=', true)
        .executeTakeFirst();
      if (table === undefined) {
        throw new AppError('VALIDATION_FAILED', { message: 'Table not found or inactive.' });
      }
    }

    const existingLines = (
      existing === undefined
        ? []
        : await trx
            .selectFrom('order_lines')
            .selectAll()
            .where('business_id', '=', actor.businessId)
            .where('order_id', '=', existing.id)
            .execute()
    ) as OrderLineRow[];
    const existingById = new Map(existingLines.map((line) => [line.id, line]));
    const inputIds = new Set(input.order.lines.map((line) => line.id));

    const conflictingLines = await trx
      .selectFrom('order_lines')
      .select('id')
      .where('business_id', '=', actor.businessId)
      .where('id', 'in', [...inputIds])
      .where('order_id', '!=', input.order.id)
      .executeTakeFirst();
    if (conflictingLines !== undefined) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'A line id is already used by another order.',
      });
    }

    const existingPayments = (
      existing === undefined
        ? []
        : await trx
            .selectFrom('payments')
            .select(['amount', 'is_change', 'status'])
            .where('business_id', '=', actor.businessId)
            .where('order_id', '=', existing.id)
            .execute()
    ) as Array<{ amount: number; is_change: boolean; status: string }>;
    const hasPayments = existingPayments.some(
      (payment) => payment.status === 'confirmed' && !payment.is_change,
    );

    if (hasPayments) {
      const changed =
        input.order.lines.some((line) => {
          const current = existingById.get(line.id);
          return current === undefined || current.voided_at !== null || !sameLine(current, line);
        }) || existingLines.some((line) => line.voided_at === null && !inputIds.has(line.id));
      if (changed) {
        throw new AppError('ORDER_LOCKED');
      }
    }

    const productIds = [...new Set(input.order.lines.map((line) => line.product_id))];
    const products = new Map(
      (
        await trx
          .selectFrom('products')
          .select(['id', 'name', 'price', 'tax_rate_bp', 'active'])
          .where('business_id', '=', actor.businessId)
          .where('id', 'in', productIds)
          .execute()
      ).map((product) => [product.id, product as ProductRow]),
    );

    for (const line of input.order.lines) {
      if (line.discount_bp > actor.maxDiscountBp) {
        throw new AppError('DISCOUNT_LIMIT_EXCEEDED', {
          message: `Your discount limit is ${actor.maxDiscountBp / 100}%.`,
        });
      }
      const current = existingById.get(line.id);
      if (current !== undefined && current.voided_at !== null) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'A removed line cannot be added back to this order.',
        });
      }
      if (current !== undefined && current.product_id !== line.product_id) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'An existing line cannot switch to a different product.',
        });
      }
      if (current === undefined) {
        const product = products.get(line.product_id);
        if (product === undefined || !product.active) {
          throw new AppError('VALIDATION_FAILED', {
            message: 'The product is not available.',
          });
        }
      }
    }

    const now = new Date();
    if (existing === undefined) {
      await trx
        .insertInto('orders')
        .values({
          id: input.order.id,
          business_id: actor.businessId,
          session_id: session.id,
          register_id: session.register_id,
          status: 'open',
          table_id: input.order.table_id ?? null,
          tab_name: blankToNull(input.order.tab_name),
          note: blankToNull(input.order.note),
          created_by: actor.id,
        })
        .execute();
    }

    let total = 0;
    let taxTotal = 0;
    let discountTotal = 0;

    for (const line of input.order.lines) {
      const current = existingById.get(line.id);
      const unitPrice = current?.unit_price ?? products.get(line.product_id)!.price;
      const taxRateBp = current?.tax_rate_bp ?? products.get(line.product_id)!.tax_rate_bp;
      const nameSnapshot = current?.name_snapshot ?? products.get(line.product_id)!.name;
      const note = blankToNull(line.note);
      const totals = lineTotals(unitPrice, line.qty, line.discount_bp, taxRateBp);

      if (current === undefined) {
        await trx
          .insertInto('order_lines')
          .values({
            id: line.id,
            business_id: actor.businessId,
            order_id: input.order.id,
            product_id: line.product_id,
            name_snapshot: nameSnapshot,
            unit_price: unitPrice,
            qty: line.qty,
            discount_bp: line.discount_bp,
            tax_rate_bp: taxRateBp,
            line_total: totals.lineTotal,
            line_tax: totals.lineTax,
            note,
          })
          .execute();
      } else {
        await trx
          .updateTable('order_lines')
          .set({
            qty: line.qty,
            discount_bp: line.discount_bp,
            line_total: totals.lineTotal,
            line_tax: totals.lineTax,
            note,
          })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', line.id)
          .where('order_id', '=', input.order.id)
          .execute();
      }

      total = sumUgx([total, totals.lineTotal]);
      taxTotal = sumUgx([taxTotal, totals.lineTax]);
      discountTotal = sumUgx([discountTotal, totals.discount]);
    }

    for (const line of existingLines) {
      if (line.voided_at !== null || inputIds.has(line.id)) {
        continue;
      }
      await trx
        .updateTable('order_lines')
        .set({
          voided_at: now,
          voided_by: actor.id,
          void_reason: 'Removed before payment',
        })
        .where('business_id', '=', actor.businessId)
        .where('id', '=', line.id)
        .where('order_id', '=', input.order.id)
        .execute();
    }

    const paymentMethods = await loadPaymentMethods(trx, actor.businessId, [
      ...new Set(input.payments.map((payment) => payment.payment_method_id)),
    ]);
    const registerMethods = await loadRegisterMethodMap(trx, actor.businessId, session.register_id);

    for (const payment of input.payments) {
      const method = assertMethodAvailable(
        paymentMethods.get(payment.payment_method_id),
        registerMethods,
        payment.payment_method_id,
      );
      const reference = normalizePaymentReference(payment.reference);
      if (method.requires_reference && reference === null) {
        throw new AppError('VALIDATION_FAILED', {
          message: `${method.name} requires a reference.`,
        });
      }

      const existingPayment = await trx
        .selectFrom('payments')
        .select(['order_id', 'payment_method_id', 'amount', 'reference', 'is_change', 'status'])
        .where('business_id', '=', actor.businessId)
        .where('id', '=', payment.id)
        .executeTakeFirst();

      if (existingPayment !== undefined) {
        if (
          existingPayment.order_id !== input.order.id ||
          existingPayment.payment_method_id !== payment.payment_method_id ||
          existingPayment.amount !== payment.amount ||
          blankToNull(existingPayment.reference) !== reference ||
          existingPayment.is_change ||
          existingPayment.status !== 'confirmed'
        ) {
          throw new AppError('VALIDATION_FAILED', {
            message: 'That payment id is already used for different data.',
          });
        }
        continue;
      }

      try {
        await trx
          .insertInto('payments')
          .values({
            id: payment.id,
            business_id: actor.businessId,
            order_id: input.order.id,
            session_id: session.id,
            payment_method_id: payment.payment_method_id,
            amount: payment.amount,
            is_change: false,
            reference,
            status: 'confirmed',
            created_by: actor.id,
          })
          .execute();
      } catch (error) {
        mapPaymentError(error);
      }
    }

    const payments = await trx
      .selectFrom('payments')
      .select(['amount', 'is_change', 'status'])
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', input.order.id)
      .execute();
    const confirmedTotal = sumUgx(
      payments.filter((payment) => payment.status === 'confirmed').map((payment) => payment.amount),
    );

    let change = 0;
    if (confirmedTotal > total) {
      change = confirmedTotal - total;
      const cashMethod = await findCashMethod(trx, actor.businessId, session.register_id);
      try {
        await trx
          .insertInto('payments')
          .values({
            id: randomUUID(),
            business_id: actor.businessId,
            order_id: input.order.id,
            session_id: session.id,
            payment_method_id: cashMethod.id,
            amount: -change,
            is_change: true,
            reference: null,
            status: 'confirmed',
            created_by: actor.id,
          })
          .execute();
      } catch (error) {
        mapPaymentError(error);
      }
    }

    const paid = confirmedTotal >= total;
    const nextVersion = (existing?.version ?? 0) + 1;
    let receiptNo = existing?.receipt_no ?? null;

    if (paid && receiptNo === null) {
      receiptNo = await nextReceiptNumber(trx, actor.businessId);
    }

    await trx
      .updateTable('orders')
      .set({
        table_id: input.order.table_id ?? null,
        tab_name: blankToNull(input.order.tab_name),
        note: blankToNull(input.order.note),
        total,
        tax_total: taxTotal,
        discount_total: discountTotal,
        paid_total: paid ? total : confirmedTotal,
        change_total: change,
        status: paid ? 'paid' : 'open',
        receipt_no: receiptNo,
        paid_by: paid ? actor.id : null,
        paid_at: paid ? now : null,
        version: nextVersion,
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.order.id)
      .execute();

    if (paid) {
      await deductStock(trx, actor.businessId, actor.id, input.order.id);
    }

    const detail = await loadOrderDetail(trx, actor.businessId, input.order.id);

    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: paid ? 'order.paid' : 'order.saved',
      entityType: 'order',
      entityId: detail.id,
      after: detail,
      reason: detail.tab_name ?? detail.table_name ?? null,
    });

    return detail;
  });
}

export async function getOrder(
  db: Kysely<Database>,
  businessId: string,
  orderId: string,
): Promise<OrderSummary> {
  return loadOrderDetail(db, businessId, orderId);
}

export async function listOpenOrders(
  db: Kysely<Database>,
  businessId: string,
  query: OpenOrdersQuery,
): Promise<OrderSummary[]> {
  let idsQuery = db
    .selectFrom('orders')
    .select('id')
    .where('business_id', '=', businessId)
    .where('status', '=', 'open');

  if (query.session_id !== undefined) {
    idsQuery = idsQuery.where('session_id', '=', query.session_id);
  }
  if (query.register_id !== undefined) {
    idsQuery = idsQuery.where('register_id', '=', query.register_id);
  }

  const rows = await idsQuery.orderBy('created_at').orderBy('id').execute();
  return Promise.all(rows.map((row) => loadOrderDetail(db, businessId, row.id)));
}

export async function cancelOrder(
  db: Kysely<Database>,
  actor: AuthUser,
  orderId: string,
  input: CancelOrderInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    const order = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (order === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }
    if (order.status === 'cancelled') {
      return loadOrderDetail(trx, actor.businessId, order.id);
    }
    if (order.status === 'paid') {
      throw new AppError('ORDER_FINAL');
    }

    const payments = await trx
      .selectFrom('payments')
      .select(['amount', 'status', 'is_change'])
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', order.id)
      .execute();
    if (payments.some((payment) => payment.status === 'confirmed' && !payment.is_change)) {
      throw new AppError('ORDER_LOCKED', {
        message: 'This order has payments. Finish it instead of cancelling.',
      });
    }

    const now = new Date();
    await trx
      .updateTable('orders')
      .set({
        status: 'cancelled',
        cancelled_at: now,
        cancel_reason: input.reason.trim(),
        version: order.version + 1,
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', order.id)
      .execute();

    const detail = await loadOrderDetail(trx, actor.businessId, order.id);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.cancelled',
      entityType: 'order',
      entityId: order.id,
      before: order,
      after: detail,
      reason: input.reason.trim(),
    });
    return detail;
  });
}

async function confirmedPaymentExists(
  trx: Transaction<Database>,
  businessId: string,
  orderId: string,
): Promise<boolean> {
  const payment = await trx
    .selectFrom('payments')
    .select('id')
    .where('business_id', '=', businessId)
    .where('order_id', '=', orderId)
    .where('status', '=', 'confirmed')
    .where('is_change', '=', false)
    .executeTakeFirst();
  return payment !== undefined;
}

async function assertOrderLinesUnlocked(
  trx: Transaction<Database>,
  businessId: string,
  order: OrderRow,
): Promise<void> {
  if (order.status !== 'open') {
    throw new AppError('ORDER_FINAL');
  }
  if (await confirmedPaymentExists(trx, businessId, order.id)) {
    throw new AppError('ORDER_LOCKED');
  }
}

async function assertActiveTable(
  trx: Transaction<Database>,
  businessId: string,
  tableId: string | null | undefined,
): Promise<void> {
  if (tableId === undefined || tableId === null) {
    return;
  }
  const table = await trx
    .selectFrom('tables')
    .select('id')
    .where('business_id', '=', businessId)
    .where('id', '=', tableId)
    .where('active', '=', true)
    .executeTakeFirst();
  if (table === undefined) {
    throw new AppError('VALIDATION_FAILED', { message: 'Table not found or inactive.' });
  }
}

async function recalculateOrderTotals(
  trx: Transaction<Database>,
  businessId: string,
  orderId: string,
  version: number,
): Promise<void> {
  const lines = await trx
    .selectFrom('order_lines')
    .select(['qty', 'unit_price', 'line_total', 'line_tax'])
    .where('business_id', '=', businessId)
    .where('order_id', '=', orderId)
    .where('voided_at', 'is', null)
    .execute();

  let total = 0;
  let taxTotal = 0;
  let discountTotal = 0;
  for (const line of lines) {
    total = sumUgx([total, line.line_total]);
    taxTotal = sumUgx([taxTotal, line.line_tax]);
    discountTotal = sumUgx([discountTotal, line.unit_price * line.qty - line.line_total]);
  }

  await trx
    .updateTable('orders')
    .set({
      total,
      tax_total: taxTotal,
      discount_total: discountTotal,
      version,
    })
    .where('business_id', '=', businessId)
    .where('id', '=', orderId)
    .execute();
}

export async function moveOrder(
  db: Kysely<Database>,
  actor: AuthUser,
  orderId: string,
  input: MoveOrderInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    const order = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (order === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }
    if (order.status !== 'open') {
      throw new AppError('ORDER_FINAL');
    }
    if (input.version !== undefined && input.version !== order.version) {
      throw new AppError('VERSION_CONFLICT');
    }

    await assertActiveTable(trx, actor.businessId, input.table_id);
    const tableId = input.table_id === undefined ? order.table_id : input.table_id;
    const tabName = input.tab_name === undefined ? order.tab_name : blankToNull(input.tab_name);

    await trx
      .updateTable('orders')
      .set({
        table_id: tableId,
        tab_name: tabName,
        version: order.version + 1,
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', order.id)
      .execute();

    const detail = await loadOrderDetail(trx, actor.businessId, order.id);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.moved',
      entityType: 'order',
      entityId: order.id,
      before: order,
      after: detail,
      reason: detail.tab_name ?? detail.table_name ?? null,
    });
    return detail;
  });
}

export async function mergeOrders(
  db: Kysely<Database>,
  actor: AuthUser,
  targetOrderId: string,
  input: MergeOrdersInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    if (targetOrderId === input.source_order_id) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'An order cannot be merged into itself.',
      });
    }

    const rows = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', 'in', [targetOrderId, input.source_order_id])
      .orderBy('id')
      .forUpdate()
      .execute()) as OrderRow[];

    const target = rows.find((row) => row.id === targetOrderId);
    const source = rows.find((row) => row.id === input.source_order_id);
    if (target === undefined || source === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }
    if (target.status !== 'open' || source.status !== 'open') {
      throw new AppError('ORDER_FINAL');
    }
    if (input.version !== undefined && input.version !== target.version) {
      throw new AppError('VERSION_CONFLICT');
    }
    if (target.session_id !== source.session_id) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'Orders can only be merged within the same session.',
      });
    }
    if (
      (await confirmedPaymentExists(trx, actor.businessId, target.id)) ||
      (await confirmedPaymentExists(trx, actor.businessId, source.id))
    ) {
      throw new AppError('ORDER_LOCKED', {
        message: 'Orders with payments cannot be merged.',
      });
    }

    const sourceLine = await trx
      .selectFrom('order_lines')
      .select('id')
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', source.id)
      .executeTakeFirst();
    if (sourceLine === undefined) {
      throw new AppError('VALIDATION_FAILED', { message: 'The source order has no lines.' });
    }

    await trx
      .updateTable('order_lines')
      .set({ order_id: target.id })
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', source.id)
      .execute();

    await recalculateOrderTotals(trx, actor.businessId, target.id, target.version + 1);
    await trx
      .updateTable('orders')
      .set({
        status: 'cancelled',
        total: 0,
        tax_total: 0,
        discount_total: 0,
        cancelled_at: new Date(),
        cancel_reason: `Merged into ${target.tab_name ?? target.id}`,
        version: source.version + 1,
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', source.id)
      .execute();

    const [targetDetail, sourceDetail] = await Promise.all([
      loadOrderDetail(trx, actor.businessId, target.id),
      loadOrderDetail(trx, actor.businessId, source.id),
    ]);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.merged',
      entityType: 'order',
      entityId: target.id,
      before: { target, source },
      after: { target: targetDetail, source: sourceDetail },
      reason: targetDetail.tab_name ?? targetDetail.table_name ?? null,
    });
    return targetDetail;
  });
}

export async function splitOrder(
  db: Kysely<Database>,
  actor: AuthUser,
  orderId: string,
  input: SplitOrderInput,
): Promise<SplitOrderResult> {
  if (input.id === orderId) {
    throw new AppError('VALIDATION_FAILED', { message: 'The split order needs a new id.' });
  }

  return db.transaction().execute(async (trx) => {
    const order = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (order === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }

    const existingSplit = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.id)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;
    if (existingSplit !== undefined) {
      if (existingSplit.session_id !== order.session_id || existingSplit.created_by !== actor.id) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'That split order id is already in use.',
        });
      }
      const [original, split] = await Promise.all([
        loadOrderDetail(trx, actor.businessId, order.id),
        loadOrderDetail(trx, actor.businessId, existingSplit.id),
      ]);
      return { order: original, split_order: split };
    }

    await assertOrderLinesUnlocked(trx, actor.businessId, order);
    if (input.version !== undefined && input.version !== order.version) {
      throw new AppError('VERSION_CONFLICT');
    }
    await assertActiveTable(trx, actor.businessId, input.table_id);

    const lines = (await trx
      .selectFrom('order_lines')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', order.id)
      .execute()) as OrderLineRow[];
    const linesById = new Map(lines.map((line) => [line.id, line]));
    const requested = new Map(input.lines.map((line) => [line.line_id, line.qty]));

    for (const [lineId, qty] of requested) {
      const line = linesById.get(lineId);
      if (line === undefined) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'A line does not belong to this order.',
        });
      }
      if (line.voided_at !== null) {
        throw new AppError('VALIDATION_FAILED', { message: 'A voided line cannot be split.' });
      }
      if (qty > line.qty) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'The split quantity is larger than the line quantity.',
        });
      }
    }

    let remainingQty = 0;
    for (const line of lines) {
      if (line.voided_at === null) {
        remainingQty += line.qty - (requested.get(line.id) ?? 0);
      }
    }
    if (remainingQty <= 0) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'Leave at least one item on the original order.',
      });
    }

    const now = new Date();
    await trx
      .insertInto('orders')
      .values({
        id: input.id,
        business_id: actor.businessId,
        session_id: order.session_id,
        register_id: order.register_id,
        status: 'open',
        table_id: input.table_id ?? null,
        tab_name: blankToNull(input.tab_name),
        note: null,
        created_by: actor.id,
      })
      .execute();

    for (const [lineId, qty] of requested) {
      const line = linesById.get(lineId)!;
      const remaining = line.qty - qty;
      if (remaining === 0) {
        await trx
          .updateTable('order_lines')
          .set({
            voided_at: now,
            voided_by: actor.id,
            void_reason: 'Split to a new tab',
          })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', line.id)
          .where('order_id', '=', order.id)
          .execute();
      } else {
        const totals = lineTotals(line.unit_price, remaining, line.discount_bp, line.tax_rate_bp);
        await trx
          .updateTable('order_lines')
          .set({
            qty: remaining,
            line_total: totals.lineTotal,
            line_tax: totals.lineTax,
          })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', line.id)
          .where('order_id', '=', order.id)
          .execute();
      }

      const splitTotals = lineTotals(line.unit_price, qty, line.discount_bp, line.tax_rate_bp);
      await trx
        .insertInto('order_lines')
        .values({
          id: randomUUID(),
          business_id: actor.businessId,
          order_id: input.id,
          product_id: line.product_id,
          name_snapshot: line.name_snapshot,
          unit_price: line.unit_price,
          qty,
          discount_bp: line.discount_bp,
          tax_rate_bp: line.tax_rate_bp,
          line_total: splitTotals.lineTotal,
          line_tax: splitTotals.lineTax,
          note: line.note,
        })
        .execute();
    }

    await recalculateOrderTotals(trx, actor.businessId, order.id, order.version + 1);
    await recalculateOrderTotals(trx, actor.businessId, input.id, 1);

    const [originalDetail, splitDetail] = await Promise.all([
      loadOrderDetail(trx, actor.businessId, order.id),
      loadOrderDetail(trx, actor.businessId, input.id),
    ]);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.split',
      entityType: 'order',
      entityId: order.id,
      before: order,
      after: { order: originalDetail, split_order: splitDetail },
      reason: splitDetail.tab_name ?? splitDetail.table_name ?? null,
    });
    return { order: originalDetail, split_order: splitDetail };
  });
}

export async function voidOrderLine(
  db: Kysely<Database>,
  config: Config,
  actor: AuthUser,
  orderId: string,
  lineId: string,
  input: VoidOrderLineInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    const order = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (order === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }
    if (order.status !== 'open') {
      throw new AppError('ORDER_FINAL');
    }

    const line = (await trx
      .selectFrom('order_lines')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', lineId)
      .where('order_id', '=', order.id)
      .forUpdate()
      .executeTakeFirst()) as OrderLineRow | undefined;
    if (line === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order line not found.' });
    }
    if (line.voided_at !== null) {
      return loadOrderDetail(trx, actor.businessId, order.id);
    }

    if (await confirmedPaymentExists(trx, actor.businessId, order.id)) {
      throw new AppError('ORDER_LOCKED', {
        message: 'This order has payments. Refund it instead of voiding a line.',
      });
    }

    let approverId = actor.id;
    if (!hasPermission(actor.role, 'orders:void:approve')) {
      if (input.approval === undefined) {
        throw new AppError('APPROVAL_REQUIRED');
      }
      const approver = await approveWithPin(
        trx,
        config,
        actor.businessId,
        input.approval.username,
        input.approval.pin,
      );
      approverId = approver.id;
    }

    await trx
      .updateTable('order_lines')
      .set({
        voided_at: new Date(),
        voided_by: approverId,
        void_reason: input.reason.trim(),
      })
      .where('business_id', '=', actor.businessId)
      .where('id', '=', line.id)
      .where('order_id', '=', order.id)
      .execute();

    await recalculateOrderTotals(trx, actor.businessId, order.id, order.version + 1);

    const detail = await loadOrderDetail(trx, actor.businessId, order.id);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.line_voided',
      entityType: 'order',
      entityId: order.id,
      before: line,
      after: { order: detail, approved_by: approverId },
      reason: input.reason.trim(),
    });
    return detail;
  });
}

export async function findOrderByReceipt(
  db: Kysely<Database>,
  businessId: string,
  receiptNo: string,
): Promise<OrderSummary> {
  const row = await db
    .selectFrom('orders')
    .select('id')
    .where('business_id', '=', businessId)
    .where('receipt_no', '=', receiptNo)
    .executeTakeFirst();

  if (row === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Order not found.' });
  }

  return loadOrderDetail(db, businessId, row.id);
}

export async function refundOrder(
  db: Kysely<Database>,
  actor: AuthUser,
  originalOrderId: string,
  input: RefundOrderInput,
): Promise<OrderSummary> {
  return db.transaction().execute(async (trx) => {
    const session = await trx
      .selectFrom('sessions')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.session_id)
      .forUpdate()
      .executeTakeFirst();

    if (session === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Session not found.' });
    }
    if (session.status !== 'open') {
      throw new AppError('SESSION_CLOSED');
    }

    const original = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', originalOrderId)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (original === undefined) {
      throw new AppError('NOT_FOUND', { message: 'Order not found.' });
    }
    if (original.status !== 'paid') {
      throw new AppError('ORDER_NOT_PAID');
    }
    if (original.refund_of_order_id !== null) {
      throw new AppError('REFUND_NOT_ALLOWED');
    }
    if (input.id === original.id) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'A refund order needs its own id.',
      });
    }

    const existing = (await trx
      .selectFrom('orders')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('id', '=', input.id)
      .forUpdate()
      .executeTakeFirst()) as OrderRow | undefined;

    if (existing !== undefined) {
      if (existing.refund_of_order_id !== original.id) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'That refund id is already used for a different order.',
        });
      }
      return loadOrderDetail(trx, actor.businessId, existing.id);
    }

    const method = assertMethodAvailable(
      (await loadPaymentMethods(trx, actor.businessId, [input.payment_method_id])).get(
        input.payment_method_id,
      ),
      await loadRegisterMethodMap(trx, actor.businessId, session.register_id),
      input.payment_method_id,
    );
    const reference = normalizePaymentReference(input.reference);
    if (method.requires_reference && reference === null) {
      throw new AppError('VALIDATION_FAILED', {
        message: `${method.name} requires a reference.`,
      });
    }

    const requestedLineIds = input.lines.map((line) => line.original_line_id);
    const originalLines = (await trx
      .selectFrom('order_lines')
      .selectAll()
      .where('business_id', '=', actor.businessId)
      .where('order_id', '=', original.id)
      .where('id', 'in', requestedLineIds)
      .forUpdate()
      .execute()) as OrderLineRow[];
    const originalById = new Map(originalLines.map((line) => [line.id, line]));

    const refundedRows = await trx
      .selectFrom('order_lines')
      .select(['refunded_line_id', sql<number>`coalesce(-sum(qty), 0)::int`.as('refunded_qty')])
      .where('business_id', '=', actor.businessId)
      .where('refunded_line_id', 'in', requestedLineIds)
      .where('voided_at', 'is', null)
      .groupBy('refunded_line_id')
      .execute();
    const refundedById = new Map<string, number>();
    for (const row of refundedRows) {
      if (row.refunded_line_id !== null) {
        refundedById.set(row.refunded_line_id, row.refunded_qty);
      }
    }

    const now = new Date();
    const refundLines: Array<{
      id: string;
      original: OrderLineRow;
      qty: number;
      restock: boolean;
      lineTotal: number;
      lineTax: number;
      discount: number;
    }> = [];

    for (const requestLine of input.lines) {
      const originalLine = originalById.get(requestLine.original_line_id);
      if (originalLine === undefined) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'A refund line does not belong to this order.',
        });
      }
      if (originalLine.voided_at !== null || originalLine.qty <= 0) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'A voided or refund line cannot be refunded.',
        });
      }

      const remaining = originalLine.qty - (refundedById.get(originalLine.id) ?? 0);
      if (requestLine.qty > remaining) {
        throw new AppError('REFUND_EXCEEDS_SOLD');
      }

      const totals = lineTotals(
        originalLine.unit_price,
        -requestLine.qty,
        originalLine.discount_bp,
        originalLine.tax_rate_bp,
      );
      refundLines.push({
        id: randomUUID(),
        original: originalLine,
        qty: requestLine.qty,
        restock: requestLine.restock,
        lineTotal: totals.lineTotal,
        lineTax: totals.lineTax,
        discount: totals.discount,
      });
    }

    let total = 0;
    let taxTotal = 0;
    let discountTotal = 0;
    for (const line of refundLines) {
      total = sumUgx([total, line.lineTotal]);
      taxTotal = sumUgx([taxTotal, line.lineTax]);
      discountTotal = sumUgx([discountTotal, line.discount]);
    }

    const receiptNo = await nextReceiptNumber(trx, actor.businessId);

    await trx
      .insertInto('orders')
      .values({
        id: input.id,
        business_id: actor.businessId,
        session_id: session.id,
        register_id: session.register_id,
        receipt_no: receiptNo,
        status: 'paid',
        table_id: null,
        tab_name: null,
        note: input.reason,
        total,
        tax_total: taxTotal,
        discount_total: discountTotal,
        paid_total: total,
        change_total: 0,
        refund_of_order_id: original.id,
        created_by: actor.id,
        paid_by: actor.id,
        paid_at: now,
        version: 1,
      })
      .execute();

    for (const line of refundLines) {
      await trx
        .insertInto('order_lines')
        .values({
          id: line.id,
          business_id: actor.businessId,
          order_id: input.id,
          product_id: line.original.product_id,
          name_snapshot: line.original.name_snapshot,
          unit_price: line.original.unit_price,
          qty: -line.qty,
          discount_bp: line.original.discount_bp,
          tax_rate_bp: line.original.tax_rate_bp,
          line_total: line.lineTotal,
          line_tax: line.lineTax,
          note: line.original.note,
          refunded_line_id: line.original.id,
        })
        .execute();
    }

    if (total !== 0) {
      try {
        await trx
          .insertInto('payments')
          .values({
            id: randomUUID(),
            business_id: actor.businessId,
            order_id: input.id,
            session_id: session.id,
            payment_method_id: method.id,
            amount: total,
            is_change: false,
            reference,
            status: 'confirmed',
            created_by: actor.id,
          })
          .execute();
      } catch (error) {
        mapPaymentError(error);
      }
    }

    for (const line of refundLines) {
      if (!line.restock) {
        continue;
      }
      const recipes = await trx
        .selectFrom('recipe_items')
        .select(['stock_item_id', 'quantity'])
        .where('business_id', '=', actor.businessId)
        .where('product_id', '=', line.original.product_id)
        .execute();

      for (const recipe of recipes) {
        const quantity = Number(recipe.quantity) * line.qty;
        if (quantity <= 0) {
          continue;
        }
        await trx
          .insertInto('stock_movements')
          .values({
            business_id: actor.businessId,
            stock_item_id: recipe.stock_item_id,
            kind: 'refund_return',
            quantity: String(quantity),
            order_line_id: line.id,
            reason: `Refund ${original.receipt_no ?? original.id}`,
            created_by: actor.id,
          })
          .execute();

        await trx
          .updateTable('stock_items')
          .set({ on_hand: sql<string>`on_hand + ${quantity}` })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', recipe.stock_item_id)
          .execute();
      }
    }

    const detail = await loadOrderDetail(trx, actor.businessId, input.id);
    await writeAudit(trx, {
      businessId: actor.businessId,
      actorId: actor.id,
      action: 'order.refunded',
      entityType: 'order',
      entityId: detail.id,
      before: original,
      after: detail,
      reason: input.reason,
    });
    return detail;
  });
}
