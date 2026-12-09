import { z } from 'zod';

const nameSchema = z.string().trim().min(1).max(100);
const optionalTextSchema = z.string().trim().max(500).nullable().optional();
const colorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour such as #1f2937')
  .nullable()
  .optional();
const sortOrderSchema = z.number().int().min(0).max(1_000_000);
const priceSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const taxRateSchema = z.number().int().min(0).max(10_000);

export const paymentMethodKindSchema = z.enum(['cash', 'mobile_money', 'card', 'other']);
export type PaymentMethodKind = z.infer<typeof paymentMethodKindSchema>;

export const createCategorySchema = z
  .object({
    name: nameSchema,
    parent_id: z.uuid().nullable().optional(),
    sort_order: sortOrderSchema.default(0),
    color: colorSchema,
    image_url: optionalTextSchema,
    active: z.boolean().default(true),
  })
  .strict();
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z
  .object({
    name: nameSchema.optional(),
    parent_id: z.uuid().nullable().optional(),
    sort_order: sortOrderSchema.optional(),
    color: colorSchema,
    image_url: optionalTextSchema,
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const createProductSchema = z
  .object({
    category_id: z.uuid(),
    name: nameSchema,
    family: z.string().trim().max(100).nullable().optional(),
    price: priceSchema,
    tax_rate_bp: taxRateSchema.default(0),
    barcode: z.string().trim().max(64).nullable().optional(),
    track_stock: z.boolean().default(false),
    color: colorSchema,
    image_url: optionalTextSchema,
    sort_order: sortOrderSchema.default(0),
    active: z.boolean().default(true),
  })
  .strict();
export type CreateProductInput = z.infer<typeof createProductSchema>;

export const updateProductSchema = z
  .object({
    category_id: z.uuid().optional(),
    name: nameSchema.optional(),
    family: z.string().trim().max(100).nullable().optional(),
    price: priceSchema.optional(),
    tax_rate_bp: taxRateSchema.optional(),
    barcode: z.string().trim().max(64).nullable().optional(),
    track_stock: z.boolean().optional(),
    color: colorSchema,
    image_url: optionalTextSchema,
    sort_order: sortOrderSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export const createPaymentMethodSchema = z
  .object({
    name: nameSchema,
    kind: paymentMethodKindSchema,
    is_cash: z.boolean().default(false),
    requires_reference: z.boolean().default(false),
    sort_order: sortOrderSchema.default(0),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((value) => !(value.is_cash && value.requires_reference), {
    message: 'A cash method cannot require a reference',
    path: ['requires_reference'],
  });
export type CreatePaymentMethodInput = z.infer<typeof createPaymentMethodSchema>;

export const updatePaymentMethodSchema = z
  .object({
    name: nameSchema.optional(),
    kind: paymentMethodKindSchema.optional(),
    is_cash: z.boolean().optional(),
    requires_reference: z.boolean().optional(),
    sort_order: sortOrderSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdatePaymentMethodInput = z.infer<typeof updatePaymentMethodSchema>;

export const createTableSchema = z
  .object({
    name: nameSchema,
    floor_name: z.string().trim().max(100).nullable().optional(),
    sort_order: sortOrderSchema.default(0),
    active: z.boolean().default(true),
  })
  .strict();
export type CreateTableInput = z.infer<typeof createTableSchema>;

export const updateTableSchema = z
  .object({
    name: nameSchema.optional(),
    floor_name: z.string().trim().max(100).nullable().optional(),
    sort_order: sortOrderSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateTableInput = z.infer<typeof updateTableSchema>;

export const catalogQuerySchema = z
  .object({
    since: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export interface CatalogCategory {
  id: string;
  business_id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  color: string | null;
  image_url: string | null;
  active: boolean;
  catalog_version: number;
}

export interface CatalogProduct {
  id: string;
  business_id: string;
  category_id: string;
  name: string;
  family: string | null;
  price: number;
  tax_rate_bp: number;
  barcode: string | null;
  track_stock: boolean;
  color: string | null;
  image_url: string | null;
  sort_order: number;
  active: boolean;
  catalog_version: number;
  created_at: Date;
  updated_at: Date;
}

export interface CatalogPaymentMethod {
  id: string;
  business_id: string;
  name: string;
  kind: PaymentMethodKind;
  is_cash: boolean;
  requires_reference: boolean;
  sort_order: number;
  active: boolean;
  catalog_version: number;
}

export interface CatalogTable {
  id: string;
  business_id: string;
  name: string;
  floor_name: string | null;
  sort_order: number;
  active: boolean;
  catalog_version: number;
}

export interface CatalogSettings {
  business_id: string;
  name: string;
  address: string | null;
  phone: string | null;
  tin: string | null;
  currency: string;
  timezone: string;
  receipt_header: string | null;
  receipt_footer: string | null;
  logo_url: string | null;
}

export interface CatalogResponse {
  version: number;
  categories: CatalogCategory[];
  products: CatalogProduct[];
  payment_methods: CatalogPaymentMethod[];
  tables: CatalogTable[];
  settings: CatalogSettings;
}

export interface CsvImportError {
  row: number;
  code: string;
  message: string;
  field?: string;
}

export interface CsvImportResult {
  imported: number;
  total: number;
  errors: CsvImportError[];
}
