import type {
  CatalogSettings,
  OrderSummary,
  PrintReceiptJob,
  PrintReceiptJobLine,
  PrintReceiptJobPayment,
} from '@barpos/shared';

export interface PrintJobOptions {
  kind?: 'sale' | 'refund';
  queued?: boolean;
  originalReceiptNo?: string | null;
  refundReason?: string | null;
}

function displayTable(order: OrderSummary): string | null {
  return order.tab_name ?? order.table_name;
}

export function buildOrderPrintJob(
  order: OrderSummary,
  settings: CatalogSettings,
  options: PrintJobOptions = {},
): PrintReceiptJob {
  const kind = options.kind ?? 'sale';
  const lines: PrintReceiptJobLine[] = order.lines
    .filter((line) => line.voided_at === null)
    .map((line) => ({
      name: line.name_snapshot,
      qty: Math.abs(line.qty),
      unit_price: line.unit_price,
      line_total: Math.abs(line.line_total),
      note: line.note,
    }));
  const payments: PrintReceiptJobPayment[] = order.payments.map((payment) => ({
    method_name: payment.is_change ? 'Change' : payment.payment_method_name,
    amount: Math.abs(payment.amount),
    reference: payment.reference,
    is_change: payment.is_change,
  }));

  return {
    version: 1,
    kind,
    business: {
      name: settings.name,
      address: settings.address,
      phone: settings.phone,
      tin: settings.tin,
      receipt_header: settings.receipt_header,
      receipt_footer: settings.receipt_footer,
      timezone: settings.timezone,
    },
    receipt_no: order.receipt_no,
    register_name: order.register_name,
    cashier_name: order.paid_by_name ?? order.created_by_name,
    table_label: displayTable(order),
    created_at: order.paid_at ?? order.created_at,
    is_queued: options.queued ?? false,
    original_receipt_no: kind === 'refund' ? (options.originalReceiptNo ?? null) : null,
    refund_reason: kind === 'refund' ? (options.refundReason ?? order.note) : null,
    lines,
    totals: {
      total: Math.abs(order.total),
      tax_total: Math.abs(order.tax_total),
      discount_total: Math.abs(order.discount_total),
      paid_total: Math.abs(order.paid_total),
      change_total: Math.abs(order.change_total),
    },
    payments,
  };
}

export function buildTestPrintJob(settings: CatalogSettings): PrintReceiptJob {
  return {
    version: 1,
    kind: 'test',
    business: {
      name: settings.name,
      address: settings.address,
      phone: settings.phone,
      tin: settings.tin,
      receipt_header: settings.receipt_header,
      receipt_footer: settings.receipt_footer,
      timezone: settings.timezone,
    },
    receipt_no: null,
    register_name: 'Test',
    cashier_name: 'Printer test',
    table_label: null,
    created_at: new Date().toISOString(),
    is_queued: false,
    original_receipt_no: null,
    refund_reason: null,
    lines: [],
    totals: {
      total: 0,
      tax_total: 0,
      discount_total: 0,
      paid_total: 0,
      change_total: 0,
    },
    payments: [],
  };
}
