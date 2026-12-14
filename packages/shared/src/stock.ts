import { z } from 'zod';

export const stockBaseUnitSchema = z.enum(['ml', 'g', 'unit']);
export type StockBaseUnit = z.infer<typeof stockBaseUnitSchema>;

export const stockMovementKindSchema = z.enum([
  'opening',
  'receipt',
  'sale',
  'refund_return',
  'adjustment',
  'wastage',
]);
export type StockMovementKind = z.infer<typeof stockMovementKindSchema>;

const quantityTextSchema = z.string().trim();
const decimalQuantitySchema = quantityTextSchema.regex(
  /^\d{1,11}(?:\.\d{1,3})?$/,
  'Use a quantity with at most three decimal places',
);
const signedQuantitySchema = quantityTextSchema.regex(
  /^-?\d{1,11}(?:\.\d{1,3})?$/,
  'Use a signed quantity with at most three decimal places',
);
const nonZeroQuantitySchema = signedQuantitySchema.refine(
  (value) => !/^-?0+(?:\.0+)?$/.test(value),
  'Quantity cannot be zero',
);
const positiveQuantitySchema = decimalQuantitySchema.refine(
  (value) => !/^0+(?:\.0+)?$/.test(value),
  'Quantity must be greater than zero',
);
const reasonSchema = z.string().trim().min(1).max(500);

export const createStockItemSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    base_unit: stockBaseUnitSchema,
    reorder_level: decimalQuantitySchema.default('0'),
    opening_quantity: decimalQuantitySchema.default('0'),
  })
  .strict();
export type CreateStockItemInput = z.infer<typeof createStockItemSchema>;

export const updateStockItemSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    reorder_level: decimalQuantitySchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateStockItemInput = z.infer<typeof updateStockItemSchema>;

const movementBase = {
  id: z.uuid().optional(),
};

export const stockMovementInputSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...movementBase,
      kind: z.literal('receipt'),
      quantity: positiveQuantitySchema,
      reason: reasonSchema,
    })
    .strict(),
  z
    .object({
      ...movementBase,
      kind: z.literal('adjustment'),
      quantity: nonZeroQuantitySchema,
      reason: reasonSchema,
    })
    .strict(),
  z
    .object({
      ...movementBase,
      kind: z.literal('wastage'),
      quantity: positiveQuantitySchema,
      reason: reasonSchema,
    })
    .strict(),
  z
    .object({
      ...movementBase,
      kind: z.literal('stock_take'),
      counted_quantity: decimalQuantitySchema,
      reason: z.string().trim().max(500).optional(),
    })
    .strict(),
]);
export type StockMovementInput = z.infer<typeof stockMovementInputSchema>;

export const stockMovementsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();
export type StockMovementsQuery = z.infer<typeof stockMovementsQuerySchema>;

export const recipeItemInputSchema = z
  .object({
    stock_item_id: z.uuid(),
    quantity: positiveQuantitySchema,
  })
  .strict();
export type RecipeItemInput = z.infer<typeof recipeItemInputSchema>;

export const updateRecipeSchema = z
  .object({
    items: z
      .array(recipeItemInputSchema)
      .max(200)
      .superRefine((items, context) => {
        const seen = new Set<string>();
        for (const [index, item] of items.entries()) {
          if (seen.has(item.stock_item_id)) {
            context.addIssue({
              code: 'custom',
              message: 'Each stock item can appear only once in a recipe',
              path: [index, 'stock_item_id'],
            });
          }
          seen.add(item.stock_item_id);
        }
      }),
  })
  .strict();
export type UpdateRecipeInput = z.infer<typeof updateRecipeSchema>;

export interface StockItemSummary {
  id: string;
  name: string;
  base_unit: StockBaseUnit;
  on_hand: string;
  reorder_level: string;
  active: boolean;
  below_reorder: boolean;
  negative: boolean;
}

export interface StockMovementSummary {
  id: string;
  stock_item_id: string;
  kind: StockMovementKind;
  quantity: string;
  order_line_id: string | null;
  reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface StockItemMovementResult {
  item: StockItemSummary;
  movement: StockMovementSummary | null;
}

export interface StockItemsResult {
  items: StockItemSummary[];
}

export interface StockItemResult {
  item: StockItemSummary;
}

export interface StockMovementsResult {
  movements: StockMovementSummary[];
}

export interface RecipeItemSummary {
  id: string;
  stock_item_id: string;
  stock_item_name: string;
  base_unit: StockBaseUnit;
  quantity: string;
}

export interface StockRecipe {
  product_id: string;
  product_name: string;
  track_stock: boolean;
  items: RecipeItemSummary[];
}

export interface StockRecipeResult {
  recipe: StockRecipe;
}
