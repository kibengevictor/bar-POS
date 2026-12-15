import type { PrintReceiptJob } from '@barpos/shared';
import { describe, expect, it } from 'vitest';
import { buildDrawerKick, buildReceipt, twoColumns, wrapText } from '../src/escpos.js';

const job: PrintReceiptJob = {
  version: 1,
  kind: 'sale',
  business: {
    name: 'Demo Bar',
    address: 'Kampala Road',
    phone: '+256700000000',
    tin: 'TIN-1',
    receipt_header: 'Demo Bar',
    receipt_footer: 'Thank you.',
    timezone: 'Africa/Kampala',
  },
  receipt_no: 'R-000001',
  register_name: 'Main register',
  cashier_name: 'Amina',
  table_label: 'Table 2',
  created_at: '2026-12-15T10:00:00.000Z',
  is_queued: false,
  original_receipt_no: null,
  refund_reason: null,
  lines: [
    {
      name: 'Soda 500ml',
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
    {
      method_name: 'Change',
      amount: 1_000,
      reference: null,
      is_change: true,
    },
  ],
};

describe('ESC/POS receipt builder', () => {
  it('prints receipt content, totals, payments and a cut command', () => {
    const bytes = buildReceipt(job, 48);
    const text = Buffer.from(bytes).toString('latin1');

    expect(text).toContain('SALE RECEIPT');
    expect(text).toContain('Demo Bar');
    expect(text).toContain('Receipt : R-000001');
    expect(text).toContain('Soda 500ml');
    expect(text).toContain('Total');
    expect(text).toContain('Cash');
    expect(text).toContain('Thank you.');
    expect([...bytes.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });

  it('marks queued sales and refunds clearly', () => {
    const queued = Buffer.from(buildReceipt({ ...job, is_queued: true })).toString('latin1');
    const refund = Buffer.from(
      buildReceipt({
        ...job,
        kind: 'refund',
        receipt_no: 'R-000002',
        original_receipt_no: 'R-000001',
        refund_reason: 'Customer returned it',
      }),
    ).toString('latin1');

    expect(queued).toContain('SALE RECEIPT - QUEUED');
    expect(queued).toContain('LOCAL RECEIPT - NOT YET SYNCED');
    expect(refund).toContain('REFUND RECEIPT');
    expect(refund).toContain('Original: R-000001');
    expect(refund).toContain('Customer returned it');
  });

  it('wraps long text and aligns two columns within the paper width', () => {
    expect(wrapText('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(twoColumns('Paid', 'UGX 5,000', 20)).toEqual(['Paid       UGX 5,000']);
    expect(twoColumns('A very long label', 'UGX 5,000', 16)).toEqual([
      'A very long',
      'label  UGX 5,000',
    ]);
  });

  it('builds the standard drawer kick command', () => {
    expect([...buildDrawerKick(0, 25, 250)]).toEqual([0x1b, 0x40, 0x1b, 0x70, 0, 13, 125]);
  });
});
