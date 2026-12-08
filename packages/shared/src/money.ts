// packages/shared/src/money.ts
// All money is whole Uganda shillings held in a JavaScript number that must be a safe integer.

export type Ugx = number;

export function assertUgx(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Money must be a whole number of shillings, got ${value}`);
  }
}

/** Integer division rounded half away from zero. No floating point division. */
export function roundDiv(n: number, d: number): number {
  if (d === 0) throw new RangeError('Division by zero');
  const negative = n < 0 !== d < 0;
  const a = Math.abs(n);
  const b = Math.abs(d);
  const q = Math.floor((2 * a + b) / (2 * b));
  return negative ? -q : q;
}

export interface LineInput {
  unitPrice: Ugx;
  qty: number;
  discountBp: number; // 1000 = 10%
  taxRateBp: number; // 1800 = 18%, price already includes tax
  voided?: boolean;
}

export interface LineResult {
  lineTotal: Ugx;
  lineTax: Ugx;
}

export function calcLine(line: LineInput): LineResult {
  assertUgx(line.unitPrice);
  if (!Number.isInteger(line.qty) || line.qty === 0) throw new RangeError('qty must be a non-zero integer');
  if (line.voided) return { lineTotal: 0, lineTax: 0 };
  const gross = line.unitPrice * line.qty;
  const discount = roundDiv(gross * line.discountBp, 10000);
  const lineTotal = gross - discount;
  const lineTax = roundDiv(lineTotal * line.taxRateBp, 10000 + line.taxRateBp);
  return { lineTotal, lineTax };
}

export function calcOrder(lines: LineInput[]): { total: Ugx; taxTotal: Ugx } {
  let total = 0;
  let taxTotal = 0;
  for (const line of lines) {
    const r = calcLine(line);
    total += r.lineTotal;
    taxTotal += r.lineTax;
  }
  return { total, taxTotal };
}

/** Change owed to the customer for cash tendered against an amount due. Never negative. */
export function changeDue(cashTendered: Ugx, amountDue: Ugx): Ugx {
  return Math.max(0, cashTendered - amountDue);
}

/** An order is fully paid when confirmed payments (change rows are negative) equal the total. */
export function isFullyPaid(total: Ugx, confirmedPayments: Ugx[]): boolean {
  const paid = confirmedPayments.reduce((sum, p) => sum + p, 0);
  return paid === total;
}

export function formatUgx(value: Ugx): string {
  assertUgx(value);
  return `UGX ${value.toLocaleString('en-UG')}`;
}
