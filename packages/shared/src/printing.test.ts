import { describe, expect, it } from 'vitest';
import { printDrawerJobSchema, printReceiptJobSchema } from './printing.js';

const job = {
  version: 1,
  kind: 'sale',
  business: {
    name: 'Demo Bar',
    address: 'Kampala',
    phone: null,
    tin: null,
    receipt_header: 'Demo Bar',
    receipt_footer: 'Thank you.',
    timezone: 'Africa/Kampala',
  },
  receipt_no: 'R-000001',
  register_name: 'Main',
  cashier_name: 'Amina',
  table_label: 'Table 2',
  created_at: '2026-12-15T10:00:00.000Z',
  lines: [
    {
      name: 'Soda',
      qty: 2,
      unit_price: 2_000,
      line_total: 4_000,
      note: null,
    },
  ],
  totals: {
    total: 4_000,
    tax_total: 0,
    discount_total: 0,
    paid_total: 5_000,
    change_total: 1_000,
  },
  payments: [
    {
      method_name: 'Cash',
      amount: 5_000,
      reference: null,
      is_change: false,
    },
  ],
};

describe('printing schemas', () => {
  it('accepts a valid sale print job with defaults', () => {
    const parsed = printReceiptJobSchema.parse(job);
    expect(parsed.is_queued).toBe(false);
    expect(parsed.original_receipt_no).toBeNull();
    expect(parsed.refund_reason).toBeNull();
  });

  it('rejects negative money and unknown fields', () => {
    expect(() =>
      printReceiptJobSchema.parse({
        ...job,
        totals: { ...job.totals, total: -1 },
      }),
    ).toThrow();
    expect(() => printReceiptJobSchema.parse({ ...job, unexpected: true })).toThrow();
  });

  it('defaults drawer reasons to manual', () => {
    expect(printDrawerJobSchema.parse({ version: 1 })).toMatchObject({
      reason: 'manual',
      receipt_no: null,
    });
  });
});
