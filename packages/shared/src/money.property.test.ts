import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { calcLine, calcOrder, changeDue, isFullyPaid, sumUgx } from './money.js';

const lineArbitrary = fc.record({
  unitPrice: fc.integer({ min: 0, max: 1_000_000 }),
  qty: fc.integer({ min: 1, max: 50 }),
  discountBp: fc.integer({ min: 0, max: 10_000 }),
  taxRateBp: fc.integer({ min: 0, max: 10_000 }),
});

describe('money properties', () => {
  it('never produces fractions and keeps line totals consistent with the order total', () => {
    fc.assert(
      fc.property(fc.array(lineArbitrary, { maxLength: 20 }), (lines) => {
        const order = calcOrder(lines);
        const perLine = lines.map((line) => calcLine(line));

        expect(Number.isSafeInteger(order.total)).toBe(true);
        expect(Number.isSafeInteger(order.taxTotal)).toBe(true);
        expect(order.total).toBe(sumUgx(perLine.map((line) => line.lineTotal)));
        expect(order.taxTotal).toBe(sumUgx(perLine.map((line) => line.lineTax)));

        for (const line of perLine) {
          expect(Number.isSafeInteger(line.lineTotal)).toBe(true);
          expect(Number.isSafeInteger(line.lineTax)).toBe(true);
          expect(line.lineTotal).toBeGreaterThanOrEqual(0);
          expect(line.lineTax).toBeGreaterThanOrEqual(0);
          expect(line.lineTax).toBeLessThanOrEqual(line.lineTotal);
        }
      }),
      { numRuns: 250 },
    );
  });

  it('is independent of the input order', () => {
    fc.assert(
      fc.property(fc.array(lineArbitrary, { maxLength: 20 }), (lines) => {
        const forward = calcOrder(lines);
        const reverse = calcOrder([...lines].reverse());
        expect(reverse).toEqual(forward);
      }),
      { numRuns: 150 },
    );
  });

  it('records change so that cash payments equal the amount due', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (tendered, due) => {
          const change = changeDue(tendered, due);
          expect(Number.isSafeInteger(change)).toBe(true);
          expect(change).toBeGreaterThanOrEqual(0);

          const payments = change > 0 ? [tendered, -change] : [tendered];
          expect(isFullyPaid(due, payments)).toBe(tendered >= due);
        },
      ),
      { numRuns: 250 },
    );
  });

  it('mirrors totals when a sale becomes a refund line', () => {
    fc.assert(
      fc.property(lineArbitrary, (line) => {
        const sale = calcLine(line);
        const refund = calcLine({ ...line, qty: -line.qty });
        expect(refund.lineTotal).toBe(0 - sale.lineTotal);
        expect(refund.lineTax).toBe(0 - sale.lineTax);
      }),
      { numRuns: 200 },
    );
  });
});
