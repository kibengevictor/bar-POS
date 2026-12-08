import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calcLine, calcOrder, changeDue, isFullyPaid, roundDiv } from './money.ts';

test('roundDiv rounds half away from zero', () => {
  assert.equal(roundDiv(5, 2), 3);
  assert.equal(roundDiv(-5, 2), -3);
  assert.equal(roundDiv(4, 3), 1);
  assert.equal(roundDiv(-4, 3), -1);
});

test('inclusive tax on a round amount', () => {
  const r = calcLine({ unitPrice: 11800, qty: 1, discountBp: 0, taxRateBp: 1800 });
  assert.deepEqual(r, { lineTotal: 11800, lineTax: 1800 });
});

test('discount before tax', () => {
  const r = calcLine({ unitPrice: 5000, qty: 3, discountBp: 1000, taxRateBp: 1800 });
  assert.equal(r.lineTotal, 13500);
  assert.equal(r.lineTax, 2059);
});

test('voided line contributes nothing', () => {
  const r = calcLine({ unitPrice: 5000, qty: 2, discountBp: 0, taxRateBp: 1800, voided: true });
  assert.deepEqual(r, { lineTotal: 0, lineTax: 0 });
});

test('refund line has negative total', () => {
  const r = calcLine({ unitPrice: 12000, qty: -1, discountBp: 0, taxRateBp: 0 });
  assert.equal(r.lineTotal, -12000);
});

test('worked example: two mojitos and a water paid with 30,000 cash', () => {
  const lines = [
    { unitPrice: 12000, qty: 2, discountBp: 0, taxRateBp: 0 },
    { unitPrice: 3000, qty: 1, discountBp: 0, taxRateBp: 0 },
  ];
  const { total } = calcOrder(lines);
  assert.equal(total, 27000);
  const change = changeDue(30000, total);
  assert.equal(change, 3000);
  assert.equal(isFullyPaid(total, [30000, -change]), true);
});

test('rejects fractional shillings', () => {
  assert.throws(() => calcLine({ unitPrice: 100.5, qty: 1, discountBp: 0, taxRateBp: 0 }), RangeError);
});
