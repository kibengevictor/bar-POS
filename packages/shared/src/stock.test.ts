import { describe, expect, it } from 'vitest';
import { createStockItemSchema, stockMovementInputSchema, updateRecipeSchema } from './stock.js';

describe('stock schemas', () => {
  it('accepts decimal stock quantities and rejects more than three places', () => {
    expect(
      createStockItemSchema.parse({
        name: 'Gin',
        base_unit: 'ml',
        opening_quantity: '750.5',
      }),
    ).toMatchObject({ opening_quantity: '750.5', reorder_level: '0' });

    expect(() =>
      createStockItemSchema.parse({
        name: 'Gin',
        base_unit: 'ml',
        opening_quantity: '1.2345',
      }),
    ).toThrow();
  });

  it('distinguishes signed adjustments from positive receipts and wastage', () => {
    expect(
      stockMovementInputSchema.parse({
        kind: 'adjustment',
        quantity: '-12.5',
        reason: 'Correction',
      }),
    ).toMatchObject({ kind: 'adjustment', quantity: '-12.5' });

    expect(() =>
      stockMovementInputSchema.parse({ kind: 'receipt', quantity: '-1', reason: 'Delivery' }),
    ).toThrow();
    expect(() =>
      stockMovementInputSchema.parse({ kind: 'wastage', quantity: '0', reason: 'Spillage' }),
    ).toThrow();
  });

  it('rejects duplicate stock items in a recipe', () => {
    const id = '11111111-1111-4111-8111-111111111601';
    expect(() =>
      updateRecipeSchema.parse({
        items: [
          { stock_item_id: id, quantity: '50' },
          { stock_item_id: id, quantity: '25' },
        ],
      }),
    ).toThrow();
  });
});
