// packages/shared/src/money.ts
// All money is whole Uganda shillings. Intermediate products use BigInt so no
// rounding or overflow can happen through floating-point arithmetic (BR-04).

export type Ugx = number;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

export function assertUgx(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Money must be a whole number of shillings, got ${value}`);
  }
}

export function assertBasisPoints(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new RangeError(`Basis points must be an integer between 0 and 10000, got ${value}`);
  }
}

function toIntegerBigInt(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe whole number, got ${value}`);
  }
  return BigInt(value);
}

function fromBigInt(value: bigint, label: string): number {
  if (value < MIN_SAFE || value > MAX_SAFE) {
    throw new RangeError(`${label} is outside the safe integer range`);
  }
  return Number(value);
}

function divRoundHalfAwayFromZero(n: bigint, d: bigint): bigint {
  if (d === 0n) {
    throw new RangeError('Division by zero');
  }
  const negative = n < 0n !== d < 0n;
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = (2n * a + b) / (2n * b);
  return negative ? -q : q;
}

function mulDivRound(a: number, b: number, d: number): number {
  const n = toIntegerBigInt(a, 'factor') * toIntegerBigInt(b, 'factor');
  return fromBigInt(divRoundHalfAwayFromZero(n, toIntegerBigInt(d, 'divisor')), 'result');
}

function normalizeZero(value: number): number {
  // JavaScript can produce -0 from arithmetic such as 0 * -1. Money has no
  // signed zero, and JSON would silently turn it into 0 anyway.
  return value === 0 ? 0 : value;
}

function addUgx(a: Ugx, b: Ugx): Ugx {
  assertUgx(a);
  assertUgx(b);
  const sum = a + b;
  assertUgx(sum);
  return sum;
}

/** Integer division rounded half away from zero. */
export function roundDiv(n: number, d: number): number {
  if (d === 0) {
    throw new RangeError('Division by zero');
  }
  return fromBigInt(
    divRoundHalfAwayFromZero(toIntegerBigInt(n, 'n'), toIntegerBigInt(d, 'd')),
    'result',
  );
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
  assertBasisPoints(line.discountBp);
  assertBasisPoints(line.taxRateBp);
  if (!Number.isInteger(line.qty) || line.qty === 0) {
    throw new RangeError('qty must be a non-zero integer');
  }
  if (line.voided === true) {
    return { lineTotal: 0, lineTax: 0 };
  }

  const gross = line.unitPrice * line.qty;
  assertUgx(gross);

  // Discounts are applied per line, before tax (section 12.5).
  const discount = mulDivRound(gross, line.discountBp, 10_000);
  const lineTotal = normalizeZero(gross - discount);
  assertUgx(lineTotal);

  // Tax is inclusive: tax = round(total * r / (10000 + r)).
  const lineTax = normalizeZero(mulDivRound(lineTotal, line.taxRateBp, 10_000 + line.taxRateBp));
  return { lineTotal, lineTax };
}

export function calcOrder(lines: readonly LineInput[]): { total: Ugx; taxTotal: Ugx } {
  let total = 0;
  let taxTotal = 0;
  for (const line of lines) {
    const result = calcLine(line);
    total = addUgx(total, result.lineTotal);
    taxTotal = addUgx(taxTotal, result.lineTax);
  }
  return { total, taxTotal };
}

export function sumUgx(values: readonly Ugx[]): Ugx {
  return values.reduce(addUgx, 0);
}

/** Change owed to the customer for cash tendered against an amount due. Never negative. */
export function changeDue(cashTendered: Ugx, amountDue: Ugx): Ugx {
  assertUgx(cashTendered);
  assertUgx(amountDue);
  const change = cashTendered - amountDue;
  assertUgx(change);
  return Math.max(0, change);
}

/** An order is fully paid when confirmed payments (change rows are negative) equal the total. */
export function isFullyPaid(total: Ugx, confirmedPayments: readonly Ugx[]): boolean {
  assertUgx(total);
  return sumUgx(confirmedPayments) === total;
}

export function formatUgx(value: Ugx): string {
  assertUgx(value);
  return `UGX ${value.toLocaleString('en-UG')}`;
}
