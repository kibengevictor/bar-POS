import type {
  AuditReport,
  OpenTabsReport,
  SalesReport,
  StockReport,
  VoidRefundReport,
} from '@barpos/shared';

type CsvValue = string | number | boolean | null | undefined | unknown;

function cell(value: CsvValue): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const text =
    typeof value === 'object'
      ? JSON.stringify(value)
      : typeof value === 'string'
        ? value
        : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function table(headers: string[], rows: CsvValue[][]): string {
  const lines = [headers.map(cell).join(',')];
  for (const row of rows) {
    lines.push(row.map(cell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function salesCsv(report: SalesReport): string {
  return table(
    [
      'date',
      'paid_orders',
      'refund_orders',
      'gross_sales',
      'refunds',
      'net_sales',
      'discounts',
      'tax_total',
      'items_sold',
    ],
    report.by_day.map((row) => [
      row.date,
      row.paid_orders,
      row.refund_orders,
      row.gross_sales,
      row.refunds,
      row.net_sales,
      row.discounts,
      row.tax_total,
      row.items_sold,
    ]),
  );
}

export function openTabsCsv(report: OpenTabsReport): string {
  return table(
    [
      'order_id',
      'tab_name',
      'table_name',
      'session_number',
      'register_name',
      'opened_at',
      'age_minutes',
      'total',
      'paid_total',
      'due',
      'created_by_name',
    ],
    report.rows.map((row) => [
      row.order_id,
      row.tab_name,
      row.table_name,
      row.session_number,
      row.register_name,
      row.opened_at,
      row.age_minutes,
      row.total,
      row.paid_total,
      row.due,
      row.created_by_name,
    ]),
  );
}

export function stockCsv(report: StockReport): string {
  const levels = report.levels.map((row) => [
    'level',
    row.stock_item_id,
    row.name,
    row.base_unit,
    row.on_hand,
    row.reorder_level,
    row.below_reorder,
    row.negative,
    null,
    null,
  ]);
  const variance = report.variance.map((row) => [
    'variance',
    row.stock_item_id,
    row.name,
    row.base_unit,
    null,
    null,
    null,
    null,
    row.wastage_qty,
    row.adjustment_qty,
  ]);
  return table(
    [
      'section',
      'stock_item_id',
      'name',
      'base_unit',
      'on_hand',
      'reorder_level',
      'below_reorder',
      'negative',
      'wastage_qty',
      'adjustment_qty',
    ],
    [...levels, ...variance],
  );
}

export function voidsRefundsCsv(report: VoidRefundReport): string {
  return table(
    [
      'kind',
      'occurred_at',
      'order_id',
      'receipt_no',
      'line_id',
      'product_name',
      'qty',
      'amount',
      'reason',
      'actor_name',
    ],
    report.rows.map((row) => [
      row.kind,
      row.occurred_at,
      row.order_id,
      row.receipt_no,
      row.line_id,
      row.product_name,
      row.qty,
      row.amount,
      row.reason,
      row.actor_name,
    ]),
  );
}

export function auditCsv(report: AuditReport): string {
  return table(
    ['created_at', 'actor_name', 'action', 'entity_type', 'entity_id', 'reason', 'before', 'after'],
    report.rows.map((row) => [
      row.created_at,
      row.actor_name,
      row.action,
      row.entity_type,
      row.entity_id,
      row.reason,
      row.before,
      row.after,
    ]),
  );
}
