import type { CatalogSettings, OrderSummary } from '@barpos/shared';
import { describe, expect, it } from 'vitest';
import { buildOrderPrintJob, buildTestPrintJob } from './printing';

const settings: CatalogSettings = {
  business_id: 'biz-1',
  name: 'Demo Bar',
  address: 'Kampala Road',
  phone: '+256700000000',
  tin: 'TIN-1',
  receipt_header: 'Demo Bar',
  receipt_footer: 'Thank you.',
  timezone: 'Africa/Kampala',
  currency: 'UGX',
  logo_url: null,
};

const order = {
  id: 'order-1',
  receipt_no: 'R-000001',
  register_name: 'Main register',
  paid_by_name: 'Amina',
  created_by_name: 'Amina',
  tab_name: 'Tab 2',
  table_name: 'Table 5',
  paid_at: '2026-12-15T10:00:00.000Z',
  created_at: '2026-12-15T09:55:00.000Z',
  total: 10_000,
  tax_total: 1_500,
  discount_total: 500,
  paid_total: 12_000,
  change_total: 1_000,
  note: null,
  lines: [
    {
      id: 'line-1',
      name_snapshot: 'Soda',
      qty: 2,
      unit_price: 5_000,
      line_total: 10_000,
      discount_bp: 0,
      note: 'Cold',
      voided_at: null,
    },
    {
      id: 'line-2',
      name_snapshot: 'Voided item',
      qty: 1,
      unit_price: 1_000,
      line_total: 1_000,
      discount_bp: 0,
      note: null,
      voided_at: '2026-12-15T09:59:00.000Z',
    },
  ],
  payments: [
    {
      id: 'payment-1',
      payment_method_name: 'Cash',
      payment_method_kind: 'cash',
      amount: 12_000,
      is_change: false,
      reference: null,
    },
  ],
} as unknown as OrderSummary;

describe('print job builder', () => {
  it('builds a sale receipt from the order and business settings', () => {
    const job = buildOrderPrintJob(order, settings, { queued: true });

    expect(job).toMatchObject({
      version: 1,
      kind: 'sale',
      receipt_no: 'R-000001',
      register_name: 'Main register',
      cashier_name: 'Amina',
      table_label: 'Tab 2',
      is_queued: true,
      business: { name: 'Demo Bar', receipt_footer: 'Thank you.' },
      totals: { total: 10_000, paid_total: 12_000, change_total: 1_000 },
    });
    expect(job.lines).toHaveLength(1);
    expect(job.lines[0]).toMatchObject({ name: 'Soda', qty: 2, line_total: 10_000, note: 'Cold' });
    expect(job.payments[0]).toMatchObject({ method_name: 'Cash', amount: 12_000 });
  });

  it('builds a refund receipt with positive values and original receipt details', () => {
    const refund = {
      ...order,
      id: 'refund-1',
      receipt_no: 'R-000002',
      refund_of_order_id: 'order-1',
      note: 'Customer returned it',
      lines: order.lines.map((line) => ({ ...line, qty: -line.qty, line_total: -line.line_total })),
      total: -10_000,
      tax_total: -1_500,
      paid_total: -10_000,
      change_total: 0,
      payments: order.payments.map((payment) => ({ ...payment, amount: -payment.amount })),
    } as unknown as OrderSummary;

    const job = buildOrderPrintJob(refund, settings, {
      kind: 'refund',
      originalReceiptNo: 'R-000001',
    });

    expect(job.kind).toBe('refund');
    expect(job.original_receipt_no).toBe('R-000001');
    expect(job.refund_reason).toBe('Customer returned it');
    expect(job.totals.total).toBe(10_000);
    expect(job.lines[0]?.qty).toBe(2);
    expect(job.lines[0]?.line_total).toBe(10_000);
    expect(job.payments[0]?.amount).toBe(12_000);
  });

  it('builds a test receipt using the configured business header', () => {
    const job = buildTestPrintJob(settings);
    expect(job).toMatchObject({
      kind: 'test',
      receipt_no: null,
      business: { name: 'Demo Bar' },
      lines: [],
    });
  });
});
