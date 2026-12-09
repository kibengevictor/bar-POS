import type {
  CatalogCategory,
  CatalogPaymentMethod,
  CatalogProduct,
  CatalogResponse,
  CatalogSettings,
  CatalogTable,
  CreateCategoryInput,
  CreatePaymentMethodInput,
  CreateProductInput,
  CreateTableInput,
  UpdateCategoryInput,
  UpdatePaymentMethodInput,
  UpdateProductInput,
  UpdateTableInput,
} from '@barpos/shared';
import type { Kysely, Transaction, Updateable } from 'kysely';
import type { AuthUser } from '../auth/types.js';
import { writeAudit } from '../audit.js';
import type {
  CategoryTable,
  Database,
  PaymentMethodTable,
  ProductTable,
  TableTable,
} from '../db/schema.js';
import { AppError } from '../errors.js';

type Executor = Kysely<Database> | Transaction<Database>;

interface PgError {
  code?: string | undefined;
  constraint?: string | undefined;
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

function mapWriteError(error: unknown): never {
  const pg = asPgError(error);
  if (pg?.code === '23505') {
    if (pg.constraint === 'products_barcode_uq') {
      throw new AppError('BARCODE_TAKEN');
    }
    if (pg.constraint === 'payment_methods_one_cash_uq') {
      throw new AppError('CASH_METHOD_ALREADY_SET');
    }
    throw new AppError('NAME_TAKEN');
  }
  if (pg?.code === '23503') {
    throw new AppError('NOT_FOUND');
  }
  if (pg?.code === '23514') {
    throw new AppError('VALIDATION_FAILED');
  }
  throw error;
}

function hasOwn<T extends object>(value: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function blankToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function categoryValues(input: CreateCategoryInput, businessId: string) {
  return {
    business_id: businessId,
    name: input.name,
    parent_id: input.parent_id ?? null,
    sort_order: input.sort_order,
    color: input.color ?? null,
    image_url: blankToNull(input.image_url),
    active: input.active,
  };
}

function productValues(input: CreateProductInput, businessId: string) {
  return {
    business_id: businessId,
    category_id: input.category_id,
    name: input.name,
    family: blankToNull(input.family),
    price: input.price,
    tax_rate_bp: input.tax_rate_bp,
    barcode: blankToNull(input.barcode),
    track_stock: input.track_stock,
    color: input.color ?? null,
    image_url: blankToNull(input.image_url),
    sort_order: input.sort_order,
    active: input.active,
  };
}

async function assertCategory(
  db: Executor,
  businessId: string,
  categoryId: string,
  requireActive: boolean,
): Promise<void> {
  const category = await db
    .selectFrom('categories')
    .select(['id', 'active'])
    .where('business_id', '=', businessId)
    .where('id', '=', categoryId)
    .forShare()
    .executeTakeFirst();

  if (category === undefined) {
    throw new AppError('NOT_FOUND', { message: 'Category not found.' });
  }
  if (requireActive && !category.active) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Products cannot be assigned to an inactive category.',
    });
  }
}

async function assertParentCategory(
  db: Executor,
  businessId: string,
  categoryId: string | null,
  parentId: string,
): Promise<void> {
  if (parentId === categoryId) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'A category cannot be its own parent.',
    });
  }

  const categories = await db
    .selectFrom('categories')
    .select(['id', 'parent_id'])
    .where('business_id', '=', businessId)
    .execute();

  const byId = new Map(categories.map((category) => [category.id, category.parent_id]));
  if (!byId.has(parentId)) {
    throw new AppError('NOT_FOUND', { message: 'Parent category not found.' });
  }

  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (cursor === categoryId) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'That parent would create a category cycle.',
      });
    }
    cursor = byId.get(cursor) ?? null;
  }
}

export async function getCatalog(
  db: Kysely<Database>,
  businessId: string,
  since: number,
): Promise<CatalogResponse> {
  const business = await db
    .selectFrom('businesses')
    .select([
      'id',
      'name',
      'address',
      'phone',
      'tin',
      'currency',
      'timezone',
      'receipt_header',
      'receipt_footer',
      'logo_url',
    ])
    .where('id', '=', businessId)
    .executeTakeFirst();

  if (business === undefined) {
    throw new AppError('NOT_FOUND');
  }

  const versionRow = await db
    .selectFrom('catalog_versions')
    .select('version')
    .where('business_id', '=', businessId)
    .executeTakeFirst();

  const categories = await db
    .selectFrom('categories')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('catalog_version', '>', since)
    .orderBy('sort_order')
    .orderBy('name')
    .execute();

  const products = await db
    .selectFrom('products')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('catalog_version', '>', since)
    .orderBy('sort_order')
    .orderBy('name')
    .execute();

  const paymentMethods = await db
    .selectFrom('payment_methods')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('catalog_version', '>', since)
    .orderBy('sort_order')
    .orderBy('name')
    .execute();

  const tables = await db
    .selectFrom('tables')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('catalog_version', '>', since)
    .orderBy('sort_order')
    .orderBy('name')
    .execute();

  const settings: CatalogSettings = {
    business_id: business.id,
    name: business.name,
    address: business.address,
    phone: business.phone,
    tin: business.tin,
    currency: business.currency,
    timezone: business.timezone,
    receipt_header: business.receipt_header,
    receipt_footer: business.receipt_footer,
    logo_url: business.logo_url,
  };

  return {
    version: versionRow?.version ?? 1,
    categories: categories as CatalogCategory[],
    products: products as CatalogProduct[],
    payment_methods: paymentMethods as CatalogPaymentMethod[],
    tables: tables as CatalogTable[],
    settings,
  };
}

export async function createCategory(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreateCategoryInput,
): Promise<CatalogCategory> {
  try {
    return await db.transaction().execute(async (trx) => {
      if (input.parent_id !== undefined && input.parent_id !== null) {
        await assertParentCategory(trx, actor.businessId, null, input.parent_id);
      }

      const row = await trx
        .insertInto('categories')
        .values(categoryValues(input, actor.businessId))
        .returningAll()
        .executeTakeFirstOrThrow();

      const category = row as CatalogCategory;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'category.created',
        entityType: 'category',
        entityId: category.id,
        after: category,
      });
      return category;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function updateCategory(
  db: Kysely<Database>,
  actor: AuthUser,
  categoryId: string,
  input: UpdateCategoryInput,
): Promise<CatalogCategory> {
  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('categories')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', categoryId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND');
      }

      if (input.parent_id !== undefined && input.parent_id !== null) {
        await assertParentCategory(trx, actor.businessId, categoryId, input.parent_id);
      }

      if (input.active === false) {
        const activeProducts = await trx
          .selectFrom('products')
          .select((expression) => expression.fn.countAll<number>().as('count'))
          .where('business_id', '=', actor.businessId)
          .where('category_id', '=', categoryId)
          .where('active', '=', true)
          .executeTakeFirst();

        if ((activeProducts?.count ?? 0) > 0) {
          throw new AppError('CATEGORY_HAS_ACTIVE_PRODUCTS');
        }
      }

      const update: Updateable<CategoryTable> = {};
      if (hasOwn(input, 'name') && input.name !== undefined) {
        update.name = input.name;
      }
      if (hasOwn(input, 'parent_id')) {
        update.parent_id = input.parent_id ?? null;
      }
      if (hasOwn(input, 'sort_order') && input.sort_order !== undefined) {
        update.sort_order = input.sort_order;
      }
      if (hasOwn(input, 'color')) {
        update.color = input.color ?? null;
      }
      if (hasOwn(input, 'image_url')) {
        update.image_url = blankToNull(input.image_url);
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }

      const row = await trx
        .updateTable('categories')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', categoryId)
        .returningAll()
        .executeTakeFirstOrThrow();

      const before = currentRow as CatalogCategory;
      const after = row as CatalogCategory;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'category.updated',
        entityType: 'category',
        entityId: categoryId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function createProduct(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreateProductInput,
): Promise<CatalogProduct> {
  try {
    return await db.transaction().execute(async (trx) => {
      await assertCategory(trx, actor.businessId, input.category_id, true);

      const row = await trx
        .insertInto('products')
        .values(productValues(input, actor.businessId))
        .returningAll()
        .executeTakeFirstOrThrow();

      const product = row as CatalogProduct;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'product.created',
        entityType: 'product',
        entityId: product.id,
        after: product,
      });
      return product;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function updateProduct(
  db: Kysely<Database>,
  actor: AuthUser,
  productId: string,
  input: UpdateProductInput,
): Promise<CatalogProduct> {
  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('products')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', productId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND');
      }

      if (input.category_id !== undefined) {
        await assertCategory(trx, actor.businessId, input.category_id, true);
      } else if (input.active === true) {
        await assertCategory(trx, actor.businessId, currentRow.category_id, true);
      }

      const update: Updateable<ProductTable> = {
        updated_at: new Date(),
      };
      if (input.category_id !== undefined) {
        update.category_id = input.category_id;
      }
      if (input.name !== undefined) {
        update.name = input.name;
      }
      if (hasOwn(input, 'family')) {
        update.family = blankToNull(input.family);
      }
      if (input.price !== undefined) {
        update.price = input.price;
      }
      if (input.tax_rate_bp !== undefined) {
        update.tax_rate_bp = input.tax_rate_bp;
      }
      if (hasOwn(input, 'barcode')) {
        update.barcode = blankToNull(input.barcode);
      }
      if (input.track_stock !== undefined) {
        update.track_stock = input.track_stock;
      }
      if (hasOwn(input, 'color')) {
        update.color = input.color ?? null;
      }
      if (hasOwn(input, 'image_url')) {
        update.image_url = blankToNull(input.image_url);
      }
      if (input.sort_order !== undefined) {
        update.sort_order = input.sort_order;
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }

      const row = await trx
        .updateTable('products')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', productId)
        .returningAll()
        .executeTakeFirstOrThrow();

      const before = currentRow as CatalogProduct;
      const after = row as CatalogProduct;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'product.updated',
        entityType: 'product',
        entityId: productId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function createPaymentMethod(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreatePaymentMethodInput,
): Promise<CatalogPaymentMethod> {
  if (input.is_cash && input.requires_reference) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'A cash method cannot require a reference.',
    });
  }

  try {
    return await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('payment_methods')
        .values({
          business_id: actor.businessId,
          name: input.name,
          kind: input.kind,
          is_cash: input.is_cash,
          requires_reference: input.requires_reference,
          sort_order: input.sort_order,
          active: input.active,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      const method = row as CatalogPaymentMethod;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'payment_method.created',
        entityType: 'payment_method',
        entityId: method.id,
        after: method,
      });
      return method;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function updatePaymentMethod(
  db: Kysely<Database>,
  actor: AuthUser,
  methodId: string,
  input: UpdatePaymentMethodInput,
): Promise<CatalogPaymentMethod> {
  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('payment_methods')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', methodId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND');
      }

      const isCash = input.is_cash ?? currentRow.is_cash;
      const requiresReference = input.requires_reference ?? currentRow.requires_reference;
      if (isCash && requiresReference) {
        throw new AppError('VALIDATION_FAILED', {
          message: 'A cash method cannot require a reference.',
        });
      }

      const update: Updateable<PaymentMethodTable> = {};
      if (input.name !== undefined) {
        update.name = input.name;
      }
      if (input.kind !== undefined) {
        update.kind = input.kind;
      }
      if (input.is_cash !== undefined) {
        update.is_cash = input.is_cash;
      }
      if (input.requires_reference !== undefined) {
        update.requires_reference = input.requires_reference;
      }
      if (input.sort_order !== undefined) {
        update.sort_order = input.sort_order;
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }

      const row = await trx
        .updateTable('payment_methods')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', methodId)
        .returningAll()
        .executeTakeFirstOrThrow();

      const before = currentRow as CatalogPaymentMethod;
      const after = row as CatalogPaymentMethod;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'payment_method.updated',
        entityType: 'payment_method',
        entityId: methodId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function createTable(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreateTableInput,
): Promise<CatalogTable> {
  try {
    return await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('tables')
        .values({
          business_id: actor.businessId,
          name: input.name,
          floor_name: blankToNull(input.floor_name),
          sort_order: input.sort_order,
          active: input.active,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      const table = row as CatalogTable;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'table.created',
        entityType: 'table',
        entityId: table.id,
        after: table,
      });
      return table;
    });
  } catch (error) {
    mapWriteError(error);
  }
}

export async function updateTable(
  db: Kysely<Database>,
  actor: AuthUser,
  tableId: string,
  input: UpdateTableInput,
): Promise<CatalogTable> {
  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('tables')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', tableId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND');
      }

      const update: Updateable<TableTable> = {};
      if (input.name !== undefined) {
        update.name = input.name;
      }
      if (hasOwn(input, 'floor_name')) {
        update.floor_name = blankToNull(input.floor_name);
      }
      if (input.sort_order !== undefined) {
        update.sort_order = input.sort_order;
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }

      const row = await trx
        .updateTable('tables')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', tableId)
        .returningAll()
        .executeTakeFirstOrThrow();

      const before = currentRow as CatalogTable;
      const after = row as CatalogTable;
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'table.updated',
        entityType: 'table',
        entityId: tableId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    mapWriteError(error);
  }
}
