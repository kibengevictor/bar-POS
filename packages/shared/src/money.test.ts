import { describe, expect, test } from 'vitest';
import { calcLine, calcOrder, changeDue, isFullyPaid, roundDiv, sumUgx } from './money.js';

describe('money helpers', () => {
  test('roundDiv rounds half away from zero', () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(4, 3)).toBe(1);
    expect(roundDiv(-4, 3)).toBe(-1);
  });

  test('roundDiv stays exact at the edge of the safe integer range', () => {
    expect(roundDiv(Number.MAX_SAFE_INTEGER, 2)).toBe(4_503_599_627_370_496);
    expect(roundDiv(Number.MIN_SAFE_INTEGER + 1, 2)).toBe(-4_503_599_627_370_495);
  });

  test('inclusive tax on a round amount', () => {
    const result = calcLine({ unitPrice: 11_800, qty: 1, discountBp: 0, taxRateBp: 1800 });
    expect(result).toEqual({ lineTotal: 11_800, lineTax: 1800 });
  });

  test('discount before tax', () => {
    const result = calcLine({ unitPrice: 5000, qty: 3, discountBp: 1000, taxRateBp: 1800 });
    expect(result.lineTotal).toBe(13_500);
    expect(result.lineTax).toBe(2059);
  });

  test('voided line contributes nothing', () => {
    const result = calcLine({
      unitPrice: 5000,
      qty: 2,
      discountBp: 0,
      taxRateBp: 1800,
      voided: true,
    });
    expect(result).toEqual({ lineTotal: 0, lineTax: 0 });
  });

  test('refund line has negative total', () => {
    const result = calcLine({ unitPrice: 12_000, qty: -1, discountBp: 0, taxRateBp: 0 });
    expect(result.lineTotal).toBe(-12_000);
  });

  test('worked example: two mojitos and a water paid with 30,000 cash', () => {
    const lines = [
      { unitPrice: 12_000, qty: 2, discountBp: 0, taxRateBp: 0 },
      { unitPrice: 3000, qty: 1, discountBp: 0, taxRateBp: 0 },
    ];
    const { total } = calcOrder(lines);
    expect(total).toBe(27_000);

    const change = changeDue(30_000, total);
    expect(change).toBe(3000);
    expect(isFullyPaid(total, [30_000, -change])).toBe(true);
  });

  test('rejects fractional shillings', () => {
    expect(() => calcLine({ unitPrice: 100.5, qty: 1, discountBp: 0, taxRateBp: 0 })).toThrow(
      RangeError,
    );
  });

  test('rejects invalid basis points', () => {
    const base = { unitPrice: 1000, qty: 1, discountBp: 0, taxRateBp: 0 };
    expect(() => calcLine({ ...base, discountBp: 10_001 })).toThrow(RangeError);
    expect(() => calcLine({ ...base, taxRateBp: -1 })).toThrow(RangeError);
    expect(() => calcLine({ ...base, discountBp: 12.5 })).toThrow(RangeError);
  });

  test('change is never negative and partial payments are not fully paid', () => {
    expect(changeDue(1000, 5000)).toBe(0);
    expect(isFullyPaid(5000, [4000])).toBe(false);
  });

  test('sumUgx rejects sums outside the safe integer range', () => {
    expect(() => sumUgx([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
  });

  test('normalizes negative zero on refunds of free items', () => {
    const result = calcLine({ unitPrice: 0, qty: -1, discountBp: 0, taxRateBp: 0 });
    expect(result.lineTotal).toBe(0);
    expect(Object.is(result.lineTotal, -0)).toBe(false);
  });
});
