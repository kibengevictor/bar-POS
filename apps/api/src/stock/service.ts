import type {
  CreateStockItemInput,
  RecipeItemInput,
  RecipeItemSummary,
  StockItemMovementResult,
  StockItemSummary,
  StockMovementInput,
  StockMovementKind,
  StockMovementSummary,
  StockMovementsQuery,
  StockRecipe,
  UpdateRecipeInput,
  UpdateStockItemInput,
} from '@barpos/shared';
import type { Kysely, Transaction, Updateable } from 'kysely';
import { sql } from 'kysely';
import type { AuthUser } from '../auth/types.js';
import { writeAudit } from '../audit.js';
import type { Database, StockItemTable } from '../db/schema.js';
import { AppError } from '../errors.js';

type Executor = Kysely<Database> | Transaction<Database>;

interface PgError {
  code?: string | undefined;
  constraint?: string | undefined;
}

interface StockItemRow {
  id: string;
  name: string;
  base_unit: 'ml' | 'g' | 'unit';
  on_hand: string;
  reorder_level: string;
  active: boolean;
  below_reorder: boolean;
  negative: boolean;
}

interface StockMovementRow {
  id: string;
  stock_item_id: string;
  kind: StockMovementKind;
  quantity: string;
  order_line_id: string | null;
  reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
}

interface RecipeRow {
  id: string;
  stock_item_id: string;
  stock_item_name: string;
  base_unit: 'ml' | 'g' | 'unit';
  quantity: string;
}

interface ProductRecipeRow {
  id: string;
  name: string;
  track_stock: boolean;
}

function asPgError(error: unknown): PgError | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const candidate = error as { code?: unknown; constraint?: unknown };
    return {
      code: typeof candidate.code === 'string' ? candidate.code : undefined,
      constraint: typeof candidate.constraint === 'string' ? candidate.constraint : undefined,
    };
  }
  return null;
}

function mapStockError(error: unknown): never {
  const pg = asPgError(error);
  if (pg?.code === '23505') {
    if (pg.constraint?.includes('stock_items') === true) {
      throw new AppError('NAME_TAKEN');
    }
    throw new AppError('VALIDATION_FAILED', {
      message: 'That record already exists.',
    });
  }
  if (pg?.code === '23503') {
    throw new AppError('NOT_FOUND');
  }
  if (pg?.code === '23514' || pg?.code === '22003') {
    throw new AppError('VALIDATION_FAILED', {
      message: 'A quantity is outside the supported range.',
    });
  }
  throw error;
}

function quantityMilli(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (match === null) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Use quantities with at most three decimal places.',
    });
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2] ?? '0');
  const fraction = BigInt((match[3] ?? '').padEnd(3, '0'));
  return sign * (whole * 1000n + fraction);
}

function formatQuantity(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${absolute / 1000n}.${String(absolute % 1000n).padStart(3, '0')}`;
}

function sameQuantity(left: string, right: string): boolean {
  return quantityMilli(left) === quantityMilli(right);
}

function stockItemSelection() {
  return [
    'id',
    'name',
    'base_unit',
    'on_hand',
    'reorder_level',
    'active',
    sql<boolean>`(reorder_level > 0 and on_hand <= reorder_level)`.as('below_reorder'),
    sql<boolean>`(on_hand < 0)`.as('negative'),
  ] as const;
}

function stockMovementSelection() {
  return [
    'm.id',
    'm.stock_item_id',
    'm.kind',
    'm.quantity',
    'm.order_line_id',
    'm.reason',
    'm.created_by',
    'u.name as created_by_name',
    'm.created_at',
  ] as const;
}

function summary(row: StockItemRow): StockItemSummary {
  return {
    id: row.id,
    name: row.name,
    base_unit: row.base_unit,
    on_hand: row.on_hand,
    reorder_level: row.reorder_level,
    active: row.active,
    below_reorder: row.below_reorder,
    negative: row.negative,
  };
}

function movementSummary(row: StockMovementRow): StockMovementSummary {
  return {
    id: row.id,
    stock_item_id: row.stock_item_id,
    kind: row.kind,
    quantity: row.quantity,
    order_line_id: row.order_line_id,
    reason: row.reason,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at.toISOString(),
  };
}

async function loadStockItem(
  db: Executor,
  businessId: string,
  stockItemId: string,
): Promise<StockItemSummary | undefined> {
  const row = (await db
    .selectFrom('stock_items')
    .select(stockItemSelection())
    .where('business_id', '=', businessId)
    .where('id', '=', stockItemId)
    .executeTakeFirst()) as StockItemRow | undefined;
  return row === undefined ? undefined : summary(row);
}

async function requireStockItem(
  db: Executor,
  businessId: string,
  stockItemId: string,
): Promise<StockItemSummary> {
  const item = await loadStockItem(db, businessId, stockItemId);
  if (item === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Stock item not found.' });
  }
  return item;
}

async function loadMovement(
  db: Executor,
  businessId: string,
  movementId: string,
): Promise<StockMovementSummary | undefined> {
  const row = (await db
    .selectFrom('stock_movements as m')
    .leftJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'm.business_id').onRef('u.id', '=', 'm.created_by'),
    )
    .select(stockMovementSelection())
    .where('m.business_id', '=', businessId)
    .where('m.id', '=', movementId)
    .executeTakeFirst()) as StockMovementRow | undefined;
  return row === undefined ? undefined : movementSummary(row);
}

function stockTakeReason(reason: string | undefined, countedMilli: bigint): string {
  return `${reason?.trim() || 'Stock take'} (counted ${formatQuantity(countedMilli)})`;
}

function expectedMovement(input: StockMovementInput): {
  kind: StockMovementKind;
  quantity: string | null;
  reason: string;
} {
  if (input.kind === 'receipt') {
    return {
      kind: 'receipt',
      quantity: formatQuantity(quantityMilli(input.quantity)),
      reason: input.reason,
    };
  }
  if (input.kind === 'adjustment') {
    return {
      kind: 'adjustment',
      quantity: formatQuantity(quantityMilli(input.quantity)),
      reason: input.reason,
    };
  }
  if (input.kind === 'wastage') {
    return {
      kind: 'wastage',
      quantity: formatQuantity(-quantityMilli(input.quantity)),
      reason: input.reason,
    };
  }
  return {
    kind: 'adjustment',
    quantity: null,
    reason: stockTakeReason(input.reason, quantityMilli(input.counted_quantity)),
  };
}

function movementMatches(existing: StockMovementSummary, input: StockMovementInput): boolean {
  const expected = expectedMovement(input);
  return (
    existing.kind === expected.kind &&
    (expected.quantity === null || sameQuantity(existing.quantity, expected.quantity)) &&
    (existing.reason ?? '') === expected.reason
  );
}

export async function listStockItems(
  db: Kysely<Database>,
  businessId: string,
): Promise<StockItemSummary[]> {
  const rows = (await db
    .selectFrom('stock_items')
    .select(stockItemSelection())
    .where('business_id', '=', businessId)
    .orderBy('active', 'desc')
    .orderBy('name')
    .execute()) as StockItemRow[];
  return rows.map(summary);
}

export async function createStockItem(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreateStockItemInput,
): Promise<StockItemMovementResult> {
  try {
    return await db.transaction().execute(async (trx) => {
      const openingMilli = quantityMilli(input.opening_quantity);
      const row = await trx
        .insertInto('stock_items')
        .values({
          business_id: actor.businessId,
          name: input.name,
          base_unit: input.base_unit,
          on_hand: formatQuantity(openingMilli),
          reorder_level: formatQuantity(quantityMilli(input.reorder_level)),
          active: true,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      let movement: StockMovementSummary | null = null;
      if (openingMilli > 0n) {
        const inserted = await trx
          .insertInto('stock_movements')
          .values({
            business_id: actor.businessId,
            stock_item_id: row.id,
            kind: 'opening',
            quantity: formatQuantity(openingMilli),
            reason: 'Opening stock',
            created_by: actor.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        movement = (await loadMovement(trx, actor.businessId, inserted.id)) ?? null;
      }

      const item = await requireStockItem(trx, actor.businessId, row.id);
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'stock_item.created',
        entityType: 'stock_item',
        entityId: item.id,
        after: { item, movement },
      });
      return { item, movement };
    });
  } catch (error) {
    mapStockError(error);
  }
}

export async function updateStockItem(
  db: Kysely<Database>,
  actor: AuthUser,
  stockItemId: string,
  input: UpdateStockItemInput,
): Promise<StockItemSummary> {
  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('stock_items')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', stockItemId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND', { message: 'Stock item not found.' });
      }

      const update: Updateable<StockItemTable> = {};
      if (input.name !== undefined) {
        update.name = input.name;
      }
      if (input.reorder_level !== undefined) {
        update.reorder_level = formatQuantity(quantityMilli(input.reorder_level));
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }

      await trx
        .updateTable('stock_items')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', stockItemId)
        .execute();

      const before = summary({
        ...currentRow,
        below_reorder:
          quantityMilli(currentRow.reorder_level) > 0n &&
          quantityMilli(currentRow.on_hand) <= quantityMilli(currentRow.reorder_level),
        negative: quantityMilli(currentRow.on_hand) < 0n,
      });
      const after = await requireStockItem(trx, actor.businessId, stockItemId);
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'stock_item.updated',
        entityType: 'stock_item',
        entityId: stockItemId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    mapStockError(error);
  }
}

export async function listStockMovements(
  db: Kysely<Database>,
  businessId: string,
  stockItemId: string,
  query: StockMovementsQuery,
): Promise<StockMovementSummary[]> {
  await requireStockItem(db, businessId, stockItemId);
  const rows = (await db
    .selectFrom('stock_movements as m')
    .leftJoin('users as u', (join) =>
      join.onRef('u.business_id', '=', 'm.business_id').onRef('u.id', '=', 'm.created_by'),
    )
    .select(stockMovementSelection())
    .where('m.business_id', '=', businessId)
    .where('m.stock_item_id', '=', stockItemId)
    .orderBy('m.created_at', 'desc')
    .limit(query.limit)
    .execute()) as StockMovementRow[];
  return rows.map(movementSummary);
}

export async function recordStockMovement(
  db: Kysely<Database>,
  actor: AuthUser,
  stockItemId: string,
  input: StockMovementInput,
): Promise<StockItemMovementResult> {
  try {
    return await db.transaction().execute(async (trx) => {
      const itemRow = await trx
        .selectFrom('stock_items')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', stockItemId)
        .forUpdate()
        .executeTakeFirst();

      if (itemRow === undefined) {
        throw new AppError('NOT_FOUND', { message: 'Stock item not found.' });
      }

      if (input.id !== undefined) {
        const existing = await loadMovement(trx, actor.businessId, input.id);
        if (existing !== undefined) {
          if (existing.stock_item_id !== stockItemId || !movementMatches(existing, input)) {
            throw new AppError('VALIDATION_FAILED', {
              message: 'That movement id was already used for a different stock movement.',
            });
          }
          return {
            item: await requireStockItem(trx, actor.businessId, stockItemId),
            movement: existing,
          };
        }
      }

      let kind: StockMovementKind;
      let deltaMilli: bigint;
      let storedQuantity: string;
      let reason: string;
      let stockTakeCountedMilli: bigint | null = null;

      if (input.kind === 'stock_take') {
        stockTakeCountedMilli = quantityMilli(input.counted_quantity);
        deltaMilli = stockTakeCountedMilli - quantityMilli(itemRow.on_hand);
        kind = 'adjustment';
        storedQuantity = formatQuantity(deltaMilli);
        reason = stockTakeReason(input.reason, stockTakeCountedMilli);
      } else if (input.kind === 'wastage') {
        deltaMilli = -quantityMilli(input.quantity);
        kind = 'wastage';
        storedQuantity = formatQuantity(deltaMilli);
        reason = input.reason;
      } else {
        deltaMilli = quantityMilli(input.quantity);
        kind = input.kind;
        storedQuantity = formatQuantity(deltaMilli);
        reason = input.reason;
      }

      if (deltaMilli === 0n) {
        const item = await requireStockItem(trx, actor.businessId, stockItemId);
        await writeAudit(trx, {
          businessId: actor.businessId,
          actorId: actor.id,
          action: 'stock.movement_recorded',
          entityType: 'stock_item',
          entityId: stockItemId,
          after: {
            item,
            movement: null,
            counted_quantity:
              stockTakeCountedMilli === null
                ? formatQuantity(deltaMilli)
                : formatQuantity(stockTakeCountedMilli),
          },
          reason,
        });
        return { item, movement: null };
      }

      if (stockTakeCountedMilli === null) {
        await trx
          .updateTable('stock_items')
          .set({ on_hand: sql<string>`on_hand + ${storedQuantity}::numeric` })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', stockItemId)
          .execute();
      } else {
        await trx
          .updateTable('stock_items')
          .set({ on_hand: formatQuantity(stockTakeCountedMilli) })
          .where('business_id', '=', actor.businessId)
          .where('id', '=', stockItemId)
          .execute();
      }

      const inserted = await trx
        .insertInto('stock_movements')
        .values({
          ...(input.id === undefined ? {} : { id: input.id }),
          business_id: actor.businessId,
          stock_item_id: stockItemId,
          kind,
          quantity: storedQuantity,
          order_line_id: null,
          reason,
          created_by: actor.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const item = await requireStockItem(trx, actor.businessId, stockItemId);
      const movement = await loadMovement(trx, actor.businessId, inserted.id);
      if (movement === undefined) {
        throw new AppError('INTERNAL');
      }
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'stock.movement_recorded',
        entityType: 'stock_item',
        entityId: stockItemId,
        after: { item, movement },
        reason,
      });
      return { item, movement };
    });
  } catch (error) {
    mapStockError(error);
  }
}

async function loadRecipe(
  db: Executor,
  businessId: string,
  product: ProductRecipeRow,
): Promise<StockRecipe> {
  const rows = (await db
    .selectFrom('recipe_items as r')
    .innerJoin('stock_items as s', (join) =>
      join.onRef('s.business_id', '=', 'r.business_id').onRef('s.id', '=', 'r.stock_item_id'),
    )
    .select(['r.id', 'r.stock_item_id', 's.name as stock_item_name', 's.base_unit', 'r.quantity'])
    .where('r.business_id', '=', businessId)
    .where('r.product_id', '=', product.id)
    .orderBy('s.name')
    .execute()) as RecipeRow[];

  const items: RecipeItemSummary[] = rows.map((row) => ({
    id: row.id,
    stock_item_id: row.stock_item_id,
    stock_item_name: row.stock_item_name,
    base_unit: row.base_unit,
    quantity: row.quantity,
  }));

  return {
    product_id: product.id,
    product_name: product.name,
    track_stock: product.track_stock,
    items,
  };
}

async function requireProductRecipe(
  db: Executor,
  businessId: string,
  productId: string,
  lock: boolean,
): Promise<{ product: ProductRecipeRow; recipe: StockRecipe }> {
  let query = db
    .selectFrom('products')
    .select(['id', 'name', 'track_stock'])
    .where('business_id', '=', businessId)
    .where('id', '=', productId);
  if (lock) {
    query = query.forUpdate();
  }
  const product = (await query.executeTakeFirst()) as ProductRecipeRow | undefined;
  if (product === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Product not found.' });
  }
  return { product, recipe: await loadRecipe(db, businessId, product) };
}

export async function getProductRecipe(
  db: Kysely<Database>,
  businessId: string,
  productId: string,
): Promise<StockRecipe> {
  return (await requireProductRecipe(db, businessId, productId, false)).recipe;
}

export async function updateProductRecipe(
  db: Kysely<Database>,
  actor: AuthUser,
  productId: string,
  input: UpdateRecipeInput,
): Promise<StockRecipe> {
  try {
    return await db.transaction().execute(async (trx) => {
      const current = await requireProductRecipe(trx, actor.businessId, productId, true);

      if (input.items.length > 0 && !current.product.track_stock) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'Turn on stock tracking for this product before adding a recipe.',
        });
      }

      if (input.items.length > 0) {
        const ids = input.items.map((item) => item.stock_item_id);
        const stockItems = await trx
          .selectFrom('stock_items')
          .select(['id', 'active'])
          .where('business_id', '=', actor.businessId)
          .where('id', 'in', ids)
          .execute();
        const byId = new Map(stockItems.map((item) => [item.id, item]));
        for (const id of ids) {
          const stockItem = byId.get(id);
          if (stockItem === undefined) {
            throw new AppError('NOT_FOUND', {
              message: 'A stock item in the recipe was not found.',
            });
          }
          if (!stockItem.active) {
            throw new AppError('VALIDATION_FAILED', {
              message: 'Recipes can only use active stock items.',
            });
          }
        }
      }

      await trx
        .deleteFrom('recipe_items')
        .where('business_id', '=', actor.businessId)
        .where('product_id', '=', productId)
        .execute();

      if (input.items.length > 0) {
        await trx
          .insertInto('recipe_items')
          .values(
            input.items.map((item: RecipeItemInput) => ({
              business_id: actor.businessId,
              product_id: productId,
              stock_item_id: item.stock_item_id,
              quantity: formatQuantity(quantityMilli(item.quantity)),
            })),
          )
          .execute();
      }

      const recipe = (await requireProductRecipe(trx, actor.businessId, productId, false)).recipe;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'product.recipe_updated',
        entityType: 'product',
        entityId: productId,
        before: current.recipe,
        after: recipe,
      });
      return recipe;
    });
  } catch (error) {
    mapStockError(error);
  }
}
