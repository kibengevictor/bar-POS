import {
  sumUgx,
  type AuditReport,
  type AuditReportQuery,
  type AuditReportRow,
  type CategorySalesRow,
  type HourSalesRow,
  type OpenTabRow,
  type OpenTabsReport,
  type PaymentMethodSalesRow,
  type ProductSalesRow,
  type ReportRange,
  type ReportRangeQuery,
  type SalesDayRow,
  type SalesReport,
  type SalesSummaryTotals,
  type StaffSalesRow,
  type StockLevelRow,
  type StockReport,
  type StockVarianceRow,
  type VoidRefundKind,
  type VoidRefundReport,
} from '@barpos/shared';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '../db/schema.js';
import { AppError } from '../errors.js';

interface BusinessRow {
  timezone: string;
}

interface RangeBounds {
  timezone: string;
  start: ReturnType<typeof sql<Date>>;
  end: ReturnType<typeof sql<Date>>;
}

async function rangeBounds(
  db: Kysely<Database>,
  businessId: string,
  query: ReportRangeQuery,
): Promise<RangeBounds> {
  const business = (await db
    .selectFrom('businesses')
    .select('timezone')
    .where('id', '=', businessId)
    .executeTakeFirst()) as BusinessRow | undefined;
  if (business === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Business not found.' });
  }
  return {
    timezone: business.timezone,
    start: sql<Date>`(${query.from}::date AT TIME ZONE ${business.timezone})`,
    end: sql<Date>`((${query.to}::date + 1) AT TIME ZONE ${business.timezone})`,
  };
}

function range(query: ReportRangeQuery): ReportRange {
  return {
    from: query.from,
    to: query.to,
    generated_at: new Date().toISOString(),
  };
}

interface SalesTotalsRow {
  paid_orders: number;
  refund_orders: number;
  gross_sales: number;
  refunds: number;
  net_sales: number;
  discounts: number;
  tax_total: number;
}

async function salesTotals(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<SalesSummaryTotals> {
  const row = (await db
    .selectFrom('orders')
    .select([
      sql<number>`count(*) filter (where refund_of_order_id is null)::int`.as('paid_orders'),
      sql<number>`count(*) filter (where refund_of_order_id is not null)::int`.as('refund_orders'),
      sql<number>`coalesce(sum(total) filter (where refund_of_order_id is null), 0)::bigint`.as(
        'gross_sales',
      ),
      sql<number>`coalesce(-sum(total) filter (where refund_of_order_id is not null), 0)::bigint`.as(
        'refunds',
      ),
      sql<number>`coalesce(sum(total), 0)::bigint`.as('net_sales'),
      sql<number>`coalesce(sum(discount_total), 0)::bigint`.as('discounts'),
      sql<number>`coalesce(sum(tax_total), 0)::bigint`.as('tax_total'),
    ])
    .where('business_id', '=', businessId)
    .where('status', '=', 'paid')
    .where('paid_at', '>=', bounds.start)
    .where('paid_at', '<', bounds.end)
    .executeTakeFirstOrThrow()) as SalesTotalsRow;

  const items = await db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
    )
    .select(sql<number>`coalesce(sum(l.qty), 0)::int`.as('items_sold'))
    .where('l.business_id', '=', businessId)
    .where('o.status', '=', 'paid')
    .where('o.refund_of_order_id', 'is', null)
    .where('o.paid_at', '>=', bounds.start)
    .where('o.paid_at', '<', bounds.end)
    .where('l.voided_at', 'is', null)
    .executeTakeFirstOrThrow();

  return {
    paid_orders: row.paid_orders,
    refund_orders: row.refund_orders,
    gross_sales: row.gross_sales,
    refunds: row.refunds,
    net_sales: row.net_sales,
    discounts: row.discounts,
    tax_total: row.tax_total,
    items_sold: items.items_sold,
  };
}

async function salesByDay(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<SalesDayRow[]> {
  const rows = await db
    .selectFrom('orders')
    .select([
      sql<string>`to_char(paid_at at time zone ${bounds.timezone}, 'YYYY-MM-DD')`.as('date'),
      sql<number>`count(*) filter (where refund_of_order_id is null)::int`.as('paid_orders'),
      sql<number>`count(*) filter (where refund_of_order_id is not null)::int`.as('refund_orders'),
      sql<number>`coalesce(sum(total) filter (where refund_of_order_id is null), 0)::bigint`.as(
        'gross_sales',
      ),
      sql<number>`coalesce(-sum(total) filter (where refund_of_order_id is not null), 0)::bigint`.as(
        'refunds',
      ),
      sql<number>`coalesce(sum(total), 0)::bigint`.as('net_sales'),
      sql<number>`coalesce(sum(discount_total), 0)::bigint`.as('discounts'),
      sql<number>`coalesce(sum(tax_total), 0)::bigint`.as('tax_total'),
    ])
    .where('business_id', '=', businessId)
    .where('status', '=', 'paid')
    .where('paid_at', '>=', bounds.start)
    .where('paid_at', '<', bounds.end)
    .groupBy(sql`1`)
    .orderBy(sql`1`)
    .execute();

  const items = await db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
    )
    .select([
      sql<string>`to_char(o.paid_at at time zone ${bounds.timezone}, 'YYYY-MM-DD')`.as('date'),
      sql<number>`coalesce(sum(l.qty), 0)::int`.as('items_sold'),
    ])
    .where('l.business_id', '=', businessId)
    .where('o.status', '=', 'paid')
    .where('o.refund_of_order_id', 'is', null)
    .where('o.paid_at', '>=', bounds.start)
    .where('o.paid_at', '<', bounds.end)
    .where('l.voided_at', 'is', null)
    .groupBy(sql`1`)
    .execute();
  const itemsByDate = new Map(items.map((item) => [item.date, item.items_sold]));

  return rows.map((row) => ({
    date: row.date,
    paid_orders: row.paid_orders,
    refund_orders: row.refund_orders,
    gross_sales: row.gross_sales,
    refunds: row.refunds,
    net_sales: row.net_sales,
    discounts: row.discounts,
    tax_total: row.tax_total,
    items_sold: itemsByDate.get(row.date) ?? 0,
  }));
}

async function salesByProduct(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<ProductSalesRow[]> {
  return db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
    )
    .leftJoin('products as p', (join) =>
      join.onRef('p.business_id', '=', 'l.business_id').onRef('p.id', '=', 'l.product_id'),
    )
    .leftJoin('categories as c', (join) =>
      join.onRef('c.business_id', '=', 'p.business_id').onRef('c.id', '=', 'p.category_id'),
    )
    .select([
      'l.product_id',
      sql<string>`coalesce(p.name, l.name_snapshot)`.as('product_name'),
      sql<string | null>`c.name`.as('category_name'),
      sql<number>`sum(l.qty)::int`.as('qty_sold'),
      sql<number>`sum(l.line_total)::bigint`.as('revenue'),
    ])
    .where('l.business_id', '=', businessId)
    .where('o.status', '=', 'paid')
    .where('o.refund_of_order_id', 'is', null)
    .where('o.paid_at', '>=', bounds.start)
    .where('o.paid_at', '<', bounds.end)
    .where('l.voided_at', 'is', null)
    .where('l.qty', '>', 0)
    .groupBy(['l.product_id', sql`coalesce(p.name, l.name_snapshot)`, sql`c.name`])
    .orderBy(sql`sum(l.line_total)`, 'desc')
    .orderBy(sql`coalesce(p.name, l.name_snapshot)`)
    .limit(100)
    .execute();
}

async function salesByCategory(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<CategorySalesRow[]> {
  return db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
    )
    .leftJoin('products as p', (join) =>
      join.onRef('p.business_id', '=', 'l.business_id').onRef('p.id', '=', 'l.product_id'),
    )
    .leftJoin('categories as c', (join) =>
      join.onRef('c.business_id', '=', 'p.business_id').onRef('c.id', '=', 'p.category_id'),
    )
    .select([
      sql<string | null>`c.id`.as('category_id'),
      sql<string>`coalesce(c.name, 'Uncategorised')`.as('category_name'),
      sql<number>`sum(l.qty)::int`.as('qty_sold'),
      sql<number>`sum(l.line_total)::bigint`.as('revenue'),
    ])
    .where('l.business_id', '=', businessId)
    .where('o.status', '=', 'paid')
    .where('o.refund_of_order_id', 'is', null)
    .where('o.paid_at', '>=', bounds.start)
    .where('o.paid_at', '<', bounds.end)
    .where('l.voided_at', 'is', null)
    .where('l.qty', '>', 0)
    .groupBy([sql`c.id`, sql`c.name`])
    .orderBy(sql`sum(l.line_total)`, 'desc')
    .orderBy(sql`coalesce(c.name, 'Uncategorised')`)
    .execute();
}

async function salesByStaff(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<StaffSalesRow[]> {
  const sales = (await db
    .selectFrom('orders as o')
    .innerJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'o.business_id').onRef('u.id', '=', 'o.paid_by'),
    )
    .select([
      'o.paid_by as staff_id',
      'u.name as staff_name',
      sql<number>`count(*) filter (where o.refund_of_order_id is null)::int`.as('paid_orders'),
      sql<number>`coalesce(sum(o.total) filter (where o.refund_of_order_id is null), 0)::bigint`.as(
        'gross_sales',
      ),
      sql<number>`coalesce(-sum(o.total) filter (where o.refund_of_order_id is not null), 0)::bigint`.as(
        'refunds',
      ),
      sql<number>`coalesce(sum(o.discount_total) filter (where o.refund_of_order_id is null), 0)::bigint`.as(
        'discounts',
      ),
    ])
    .where('o.business_id', '=', businessId)
    .where('o.status', '=', 'paid')
    .where('o.paid_at', '>=', bounds.start)
    .where('o.paid_at', '<', bounds.end)
    .where('o.paid_by', 'is not', null)
    .groupBy(['o.paid_by', 'u.name'])
    .execute()) as Array<{
    staff_id: string;
    staff_name: string;
    paid_orders: number;
    gross_sales: number;
    refunds: number;
    discounts: number;
  }>;

  const voids = (await db
    .selectFrom('order_lines as l')
    .innerJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'l.business_id').onRef('u.id', '=', 'l.voided_by'),
    )
    .select([
      'l.voided_by as staff_id',
      'u.name as staff_name',
      sql<number>`count(*)::int`.as('void_lines'),
      sql<number>`coalesce(sum(l.line_total), 0)::bigint`.as('void_amount'),
    ])
    .where('l.business_id', '=', businessId)
    .where('l.voided_at', '>=', bounds.start)
    .where('l.voided_at', '<', bounds.end)
    .where('l.voided_by', 'is not', null)
    .groupBy(['l.voided_by', 'u.name'])
    .execute()) as Array<{
    staff_id: string;
    staff_name: string;
    void_lines: number;
    void_amount: number;
  }>;

  const staff = new Map<string, StaffSalesRow>();
  for (const row of sales) {
    staff.set(row.staff_id, {
      staff_id: row.staff_id,
      staff_name: row.staff_name,
      paid_orders: row.paid_orders,
      gross_sales: row.gross_sales,
      refunds: row.refunds,
      discounts: row.discounts,
      void_lines: 0,
      void_amount: 0,
    });
  }
  for (const row of voids) {
    const current = staff.get(row.staff_id);
    if (current === undefined) {
      staff.set(row.staff_id, {
        staff_id: row.staff_id,
        staff_name: row.staff_name,
        paid_orders: 0,
        gross_sales: 0,
        refunds: 0,
        discounts: 0,
        void_lines: row.void_lines,
        void_amount: row.void_amount,
      });
    } else {
      current.void_lines = row.void_lines;
      current.void_amount = row.void_amount;
    }
  }
  return [...staff.values()].sort(
    (left, right) =>
      right.gross_sales - left.gross_sales || left.staff_name.localeCompare(right.staff_name),
  );
}

async function salesByHour(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<HourSalesRow[]> {
  return db
    .selectFrom('orders')
    .select([
      sql<number>`extract(hour from paid_at at time zone ${bounds.timezone})::int`.as('hour'),
      sql<number>`count(*)::int`.as('paid_orders'),
      sql<number>`coalesce(sum(total), 0)::bigint`.as('revenue'),
    ])
    .where('business_id', '=', businessId)
    .where('status', '=', 'paid')
    .where('refund_of_order_id', 'is', null)
    .where('paid_at', '>=', bounds.start)
    .where('paid_at', '<', bounds.end)
    .groupBy(sql`1`)
    .orderBy(sql`1`)
    .execute();
}

async function salesByPaymentMethod(
  db: Kysely<Database>,
  businessId: string,
  bounds: RangeBounds,
): Promise<PaymentMethodSalesRow[]> {
  return db
    .selectFrom('payments as p')
    .innerJoin('orders as o', (join) =>
      join.onRef('o.business_id', '=', 'p.business_id').onRef('o.id', '=', 'p.order_id'),
    )
    .innerJoin('payment_methods as pm', (join) =>
      join.onRef('pm.business_id', '=', 'p.business_id').onRef('pm.id', '=', 'p.payment_method_id'),
    )
    .select([
      'pm.id as payment_method_id',
      'pm.name as payment_method_name',
      'pm.kind',
      sql<number>`count(*)::int`.as('payment_count'),
      sql<number>`coalesce(sum(p.amount), 0)::bigint`.as('amount'),
    ])
    .where('p.business_id', '=', businessId)
    .where('p.status', '=', 'confirmed')
    .where('p.is_change', '=', false)
    .where('p.created_at', '>=', bounds.start)
    .where('p.created_at', '<', bounds.end)
    .where('o.status', '=', 'paid')
    .groupBy(['pm.id', 'pm.name', 'pm.kind'])
    .orderBy(sql`sum(p.amount)`, 'desc')
    .execute();
}

export async function salesReport(
  db: Kysely<Database>,
  businessId: string,
  query: ReportRangeQuery,
): Promise<SalesReport> {
  const bounds = await rangeBounds(db, businessId, query);
  const [totals, byDay, byProduct, byCategory, byStaff, byHour, byPaymentMethod] =
    await Promise.all([
      salesTotals(db, businessId, bounds),
      salesByDay(db, businessId, bounds),
      salesByProduct(db, businessId, bounds),
      salesByCategory(db, businessId, bounds),
      salesByStaff(db, businessId, bounds),
      salesByHour(db, businessId, bounds),
      salesByPaymentMethod(db, businessId, bounds),
    ]);

  return {
    range: range(query),
    totals,
    by_day: byDay,
    by_product: byProduct,
    by_category: byCategory,
    by_staff: byStaff,
    by_hour: byHour,
    by_payment_method: byPaymentMethod,
  };
}

interface OpenTabQueryRow {
  order_id: string;
  tab_name: string | null;
  table_name: string | null;
  session_number: string;
  register_name: string;
  opened_at: Date;
  age_minutes: number;
  total: number;
  paid_total: number;
  due: number;
  created_by_name: string;
}

export async function openTabsReport(
  db: Kysely<Database>,
  businessId: string,
): Promise<OpenTabsReport> {
  const rows = (await db
    .selectFrom('orders as o')
    .innerJoin('sessions as s', (join) =>
      join.onRef('s.business_id', '=', 'o.business_id').onRef('s.id', '=', 'o.session_id'),
    )
    .innerJoin('registers as r', (join) =>
      join.onRef('r.business_id', '=', 'o.business_id').onRef('r.id', '=', 'o.register_id'),
    )
    .innerJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'o.business_id').onRef('u.id', '=', 'o.created_by'),
    )
    .leftJoin('tables as t', (join) =>
      join.onRef('t.business_id', '=', 'o.business_id').onRef('t.id', '=', 'o.table_id'),
    )
    .select([
      'o.id as order_id',
      'o.tab_name',
      't.name as table_name',
      's.number as session_number',
      'r.name as register_name',
      'o.created_at as opened_at',
      sql<number>`greatest(0, floor(extract(epoch from (now() - o.created_at)) / 60))::int`.as(
        'age_minutes',
      ),
      'o.total',
      'o.paid_total',
      sql<number>`greatest(o.total - o.paid_total, 0)::bigint`.as('due'),
      'u.name as created_by_name',
    ])
    .where('o.business_id', '=', businessId)
    .where('o.status', '=', 'open')
    .orderBy('o.created_at')
    .orderBy('o.id')
    .execute()) as OpenTabQueryRow[];

  const totals = {
    orders: rows.length,
    total: sumUgx(rows.map((row) => row.total)),
    paid_total: sumUgx(rows.map((row) => row.paid_total)),
    due: sumUgx(rows.map((row) => row.due)),
  };
  const tabs: OpenTabRow[] = rows.map((row) => ({
    order_id: row.order_id,
    tab_name: row.tab_name,
    table_name: row.table_name,
    session_number: row.session_number,
    register_name: row.register_name,
    opened_at: row.opened_at.toISOString(),
    age_minutes: row.age_minutes,
    total: row.total,
    paid_total: row.paid_total,
    due: row.due,
    created_by_name: row.created_by_name,
  }));

  return {
    generated_at: new Date().toISOString(),
    totals,
    rows: tabs,
  };
}

interface VoidRefundQueryRow {
  kind: VoidRefundKind;
  occurred_at: Date;
  order_id: string;
  receipt_no: string | null;
  line_id: string | null;
  product_name: string | null;
  qty: number | null;
  amount: number;
  reason: string | null;
  actor_name: string;
}

export async function voidsRefundsReport(
  db: Kysely<Database>,
  businessId: string,
  query: ReportRangeQuery,
): Promise<VoidRefundReport> {
  const bounds = await rangeBounds(db, businessId, query);

  const [voids, refunds, discounts] = await Promise.all([
    db
      .selectFrom('order_lines as l')
      .innerJoin('orders as o', (join) =>
        join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
      )
      .leftJoin('users as u', (join) =>
        join.onRef('u.business_id', '=', 'l.business_id').onRef('u.id', '=', 'l.voided_by'),
      )
      .select([
        sql<VoidRefundKind>`'void'`.as('kind'),
        'l.voided_at as occurred_at',
        'o.id as order_id',
        'o.receipt_no',
        'l.id as line_id',
        'l.name_snapshot as product_name',
        'l.qty',
        'l.line_total as amount',
        'l.void_reason as reason',
        sql<string>`coalesce(u.name, 'Unknown')`.as('actor_name'),
      ])
      .where('l.business_id', '=', businessId)
      .where('l.voided_at', '>=', bounds.start)
      .where('l.voided_at', '<', bounds.end)
      .execute(),
    db
      .selectFrom('orders as o')
      .leftJoin('users as u', (join) =>
        join.onRef('u.business_id', '=', 'o.business_id').onRef('u.id', '=', 'o.paid_by'),
      )
      .select([
        sql<VoidRefundKind>`'refund'`.as('kind'),
        'o.paid_at as occurred_at',
        'o.id as order_id',
        'o.receipt_no',
        sql<string | null>`null`.as('line_id'),
        sql<string | null>`null`.as('product_name'),
        sql<number | null>`null`.as('qty'),
        sql<number>`(-o.total)::bigint`.as('amount'),
        'o.note as reason',
        sql<string>`coalesce(u.name, 'Unknown')`.as('actor_name'),
      ])
      .where('o.business_id', '=', businessId)
      .where('o.status', '=', 'paid')
      .where('o.refund_of_order_id', 'is not', null)
      .where('o.paid_at', '>=', bounds.start)
      .where('o.paid_at', '<', bounds.end)
      .execute(),
    db
      .selectFrom('order_lines as l')
      .innerJoin('orders as o', (join) =>
        join.onRef('o.business_id', '=', 'l.business_id').onRef('o.id', '=', 'l.order_id'),
      )
      .leftJoin('users as u', (join) =>
        join.onRef('u.business_id', '=', 'o.business_id').onRef('u.id', '=', 'o.paid_by'),
      )
      .select([
        sql<VoidRefundKind>`'discount'`.as('kind'),
        'o.paid_at as occurred_at',
        'o.id as order_id',
        'o.receipt_no',
        'l.id as line_id',
        'l.name_snapshot as product_name',
        'l.qty',
        sql<number>`(l.unit_price * l.qty - l.line_total)::bigint`.as('amount'),
        sql<string>`coalesce(l.note, 'Line discount')`.as('reason'),
        sql<string>`coalesce(u.name, 'Unknown')`.as('actor_name'),
      ])
      .where('l.business_id', '=', businessId)
      .where('o.status', '=', 'paid')
      .where('o.refund_of_order_id', 'is', null)
      .where('o.paid_at', '>=', bounds.start)
      .where('o.paid_at', '<', bounds.end)
      .where('l.voided_at', 'is', null)
      .where('l.discount_bp', '>', 0)
      .execute(),
  ]);

  const rows = ([...voids, ...refunds, ...discounts] as VoidRefundQueryRow[])
    .map((row) => ({
      kind: row.kind,
      occurred_at: row.occurred_at.toISOString(),
      order_id: row.order_id,
      receipt_no: row.receipt_no,
      line_id: row.line_id,
      product_name: row.product_name,
      qty: row.qty,
      amount: row.amount,
      reason: row.reason,
      actor_name: row.actor_name,
    }))
    .sort((left, right) => right.occurred_at.localeCompare(left.occurred_at));

  const totals = {
    voids: 0,
    void_amount: 0,
    refunds: 0,
    refund_amount: 0,
    discounts: 0,
    discount_amount: 0,
  };
  for (const row of rows) {
    if (row.kind === 'void') {
      totals.voids += 1;
      totals.void_amount = sumUgx([totals.void_amount, row.amount]);
    } else if (row.kind === 'refund') {
      totals.refunds += 1;
      totals.refund_amount = sumUgx([totals.refund_amount, row.amount]);
    } else {
      totals.discounts += 1;
      totals.discount_amount = sumUgx([totals.discount_amount, row.amount]);
    }
  }

  return { range: range(query), totals, rows };
}

export async function stockReport(
  db: Kysely<Database>,
  businessId: string,
  query: ReportRangeQuery,
): Promise<StockReport> {
  const bounds = await rangeBounds(db, businessId, query);

  const levels = (await db
    .selectFrom('stock_items')
    .select([
      'id as stock_item_id',
      'name',
      'base_unit',
      'on_hand',
      'reorder_level',
      sql<boolean>`(reorder_level > 0 and on_hand <= reorder_level)`.as('below_reorder'),
      sql<boolean>`(on_hand < 0)`.as('negative'),
    ])
    .where('business_id', '=', businessId)
    .where('active', '=', true)
    .orderBy('name')
    .execute()) as StockLevelRow[];

  const variance = (await db
    .selectFrom('stock_movements as m')
    .innerJoin('stock_items as s', (join) =>
      join.onRef('s.business_id', '=', 'm.business_id').onRef('s.id', '=', 'm.stock_item_id'),
    )
    .select([
      's.id as stock_item_id',
      's.name',
      's.base_unit',
      sql<string>`coalesce(-sum(m.quantity) filter (where m.kind = 'wastage'), 0)::text`.as(
        'wastage_qty',
      ),
      sql<string>`coalesce(sum(m.quantity) filter (where m.kind = 'adjustment'), 0)::text`.as(
        'adjustment_qty',
      ),
    ])
    .where('m.business_id', '=', businessId)
    .where('m.created_at', '>=', bounds.start)
    .where('m.created_at', '<', bounds.end)
    .where('m.kind', 'in', ['adjustment', 'wastage'])
    .groupBy(['s.id', 's.name', 's.base_unit'])
    .orderBy('s.name')
    .execute()) as StockVarianceRow[];

  return { range: range(query), levels, variance };
}

export async function auditReport(
  db: Kysely<Database>,
  businessId: string,
  query: AuditReportQuery,
): Promise<AuditReport> {
  const bounds = await rangeBounds(db, businessId, query);

  let builder = db
    .selectFrom('audit_log as a')
    .leftJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'a.business_id').onRef('u.id', '=', 'a.actor_id'),
    )
    .select([
      'a.id',
      'a.created_at',
      'a.actor_id',
      'u.name as actor_name',
      'a.action',
      'a.entity_type',
      'a.entity_id',
      'a.reason',
      'a.before',
      'a.after',
    ])
    .where('a.business_id', '=', businessId)
    .where('a.created_at', '>=', bounds.start)
    .where('a.created_at', '<', bounds.end);

  if (query.action !== undefined) {
    builder = builder.where('a.action', '=', query.action);
  }
  if (query.entity_type !== undefined) {
    builder = builder.where('a.entity_type', '=', query.entity_type);
  }

  const rows = (await builder.orderBy('a.created_at', 'desc').limit(1_000).execute()) as Array<{
    id: string;
    created_at: Date;
    actor_id: string | null;
    actor_name: string | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    reason: string | null;
    before: unknown;
    after: unknown;
  }>;

  const auditRows: AuditReportRow[] = rows.map((row) => ({
    id: row.id,
    created_at: row.created_at.toISOString(),
    actor_id: row.actor_id,
    actor_name: row.actor_name,
    action: row.action,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    reason: row.reason,
    before: row.before,
    after: row.after,
  }));

  return { range: range(query), rows: auditRows };
}
