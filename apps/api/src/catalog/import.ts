import type { CreateProductInput, CsvImportError, CsvImportResult } from '@barpos/shared';
import { createProductSchema } from '@barpos/shared';
import type { Kysely } from 'kysely';
import type { AuthUser } from '../auth/types.js';
import type { Database } from '../db/schema.js';
import { AppError } from '../errors.js';
import { createProduct } from './service.js';
import { parseCsv } from './csv.js';

interface CategoryLookup {
  id: string;
  name: string;
  active: boolean;
}

type RowResult =
  { input: CreateProductInput; error?: never } | { input?: never; error: CsvImportError };

function field(values: Record<string, string>, key: string): string {
  return (values[key] ?? '').trim();
}

function parseBoolean(value: string, defaultValue: boolean): boolean | null {
  if (value.length === 0) {
    return defaultValue;
  }
  const normalized = value.toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'n'].includes(normalized)) {
    return false;
  }
  return null;
}

function parseInteger(
  value: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number | null {
  if (value.length === 0) {
    return defaultValue;
  }
  if (!/^\d+$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return null;
  }
  return parsed;
}

function rowError(row: number, code: string, message: string, fieldName?: string): RowResult {
  const error: CsvImportError = { row, code, message };
  if (fieldName !== undefined) {
    error.field = fieldName;
  }
  return { error };
}

function validateRow(
  row: number,
  values: Record<string, string>,
  categories: Map<string, CategoryLookup[]>,
): RowResult {
  const name = field(values, 'name');
  if (name.length === 0 || name.length > 100) {
    return rowError(
      row,
      'INVALID_NAME',
      'Name is required and must be 100 characters or fewer.',
      'name',
    );
  }

  const categoryName = field(values, 'category');
  if (categoryName.length === 0) {
    return rowError(row, 'CATEGORY_REQUIRED', 'Category is required.', 'category');
  }
  const matches = categories.get(categoryName.toLowerCase()) ?? [];
  if (matches.length === 0) {
    return rowError(
      row,
      'CATEGORY_NOT_FOUND',
      `No category named "${categoryName}" exists.`,
      'category',
    );
  }
  if (matches.length > 1) {
    return rowError(
      row,
      'CATEGORY_AMBIGUOUS',
      `More than one category is named "${categoryName}".`,
      'category',
    );
  }
  const category = matches[0];
  if (category === undefined || !category.active) {
    return rowError(
      row,
      'CATEGORY_INACTIVE',
      `The category "${categoryName}" is inactive.`,
      'category',
    );
  }

  const priceText = field(values, 'price');
  const price = parseInteger(priceText, Number.NaN, 0, Number.MAX_SAFE_INTEGER);
  if (price === null || Number.isNaN(price)) {
    return rowError(row, 'INVALID_PRICE', 'Price must be a whole number of UGX.', 'price');
  }

  const taxRate = parseInteger(field(values, 'tax_rate_bp'), 0, 0, 10_000);
  if (taxRate === null) {
    return rowError(
      row,
      'INVALID_TAX_RATE',
      'Tax rate must be between 0 and 10000 bp.',
      'tax_rate_bp',
    );
  }

  const sortOrder = parseInteger(field(values, 'sort_order'), 0, 0, 1_000_000);
  if (sortOrder === null) {
    return rowError(
      row,
      'INVALID_SORT_ORDER',
      'Sort order must be a non-negative integer.',
      'sort_order',
    );
  }

  const trackStock = parseBoolean(field(values, 'track_stock'), false);
  if (trackStock === null) {
    return rowError(row, 'INVALID_BOOLEAN', 'Track stock must be true or false.', 'track_stock');
  }

  const active = parseBoolean(field(values, 'active'), true);
  if (active === null) {
    return rowError(row, 'INVALID_BOOLEAN', 'Active must be true or false.', 'active');
  }

  const barcode = field(values, 'barcode');
  if (barcode.length > 64) {
    return rowError(row, 'INVALID_BARCODE', 'Barcode must be 64 characters or fewer.', 'barcode');
  }

  const family = field(values, 'family');
  if (family.length > 100) {
    return rowError(row, 'INVALID_FAMILY', 'Family must be 100 characters or fewer.', 'family');
  }

  const color = field(values, 'color');
  if (color.length > 0 && !/^#[0-9a-fA-F]{6}$/.test(color)) {
    return rowError(row, 'INVALID_COLOR', 'Colour must be a six-digit hex value.', 'color');
  }

  const imageUrl = field(values, 'image_url');
  if (imageUrl.length > 500) {
    return rowError(
      row,
      'INVALID_IMAGE_URL',
      'Image URL must be 500 characters or fewer.',
      'image_url',
    );
  }

  const candidate = {
    category_id: category.id,
    name,
    family: family.length === 0 ? null : family,
    price,
    tax_rate_bp: taxRate,
    barcode: barcode.length === 0 ? null : barcode,
    track_stock: trackStock,
    color: color.length === 0 ? null : color,
    image_url: imageUrl.length === 0 ? null : imageUrl,
    sort_order: sortOrder,
    active,
  };
  const parsed = createProductSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return rowError(
      row,
      'INVALID_ROW',
      issue?.message ?? 'The row is invalid.',
      issue?.path[0] === undefined ? undefined : String(issue.path[0]),
    );
  }
  return { input: parsed.data };
}

export async function importProductsCsv(
  db: Kysely<Database>,
  actor: AuthUser,
  csvText: string,
): Promise<CsvImportResult> {
  const parsed = parseCsv(csvText);
  const requiredHeaders = ['name', 'category', 'price'];
  const missingHeaders = requiredHeaders.filter((header) => !parsed.headers.includes(header));
  if (missingHeaders.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      message: `Missing required CSV headers: ${missingHeaders.join(', ')}.`,
      details: { missing_headers: missingHeaders },
    });
  }
  if (parsed.records.length > 5_000) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'A single import can contain at most 5000 products.',
    });
  }

  const categoryRows = await db
    .selectFrom('categories')
    .select(['id', 'name', 'active'])
    .where('business_id', '=', actor.businessId)
    .execute();

  const categories = new Map<string, CategoryLookup[]>();
  for (const category of categoryRows) {
    const key = category.name.toLowerCase();
    const existing = categories.get(key) ?? [];
    existing.push(category);
    categories.set(key, existing);
  }

  const errors: CsvImportError[] = [];
  let imported = 0;

  for (const record of parsed.records) {
    const result = validateRow(record.row, record.values, categories);
    if (result.error !== undefined) {
      errors.push(result.error);
      continue;
    }

    try {
      await createProduct(db, actor, result.input);
      imported += 1;
    } catch (error) {
      if (error instanceof AppError) {
        errors.push({ row: record.row, code: error.code, message: error.message });
        continue;
      }
      throw error;
    }
  }

  return { imported, total: parsed.records.length, errors };
}
