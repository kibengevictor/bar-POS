import { runMigrations, runSeed } from '@barpos/db';
import type { ApiErrorBody, CatalogResponse, CsvImportResult } from '@barpos/shared';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { closeDb, createDb, type DbContext } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { testConfig } from './helpers.js';
import { createTempDatabase } from './temp-database.js';

const DEMO_PASSWORD = 'barpos-dev-password';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

interface LoginBody {
  token: string;
  user: { id: string; business_id: string; role: string };
}

suite('catalogue management', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let ownerToken: string;
  let managerToken: string;
  let cashierToken: string;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    const config = testConfig({ databaseUrl: database!.url });
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });
    pool = new Pool({ connectionString: database!.url });

    ownerToken = (await login('owner')).token;
    managerToken = (await login('manager')).token;
    cashierToken = (await login('cashier')).token;
  });

  afterAll(async () => {
    if (app !== undefined) {
      await app.close();
    }
    if (context !== undefined) {
      await closeDb(context);
    }
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  function bearer(token: string): { authorization: string } {
    return { authorization: `Bearer ${token}` };
  }

  async function login(username: string): Promise<LoginBody> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: DEMO_PASSWORD },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as LoginBody;
  }

  async function catalog(token = managerToken, since = 0): Promise<CatalogResponse> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/catalog?since=${since}`,
      headers: bearer(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as CatalogResponse;
  }

  async function createCategory(token: string, name: string): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/categories',
      headers: bearer(token),
      payload: { name, sort_order: 9 },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { category: { id: string } }).category.id;
  }

  async function createProduct(
    token: string,
    categoryId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<{ id: string; price: number; catalog_version: number }> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: bearer(token),
      payload: {
        category_id: categoryId,
        name: `Product ${randomUUID().slice(0, 8)}`,
        price: 5_000,
        ...overrides,
      },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { product: { id: string; price: number; catalog_version: number } })
      .product;
  }

  it('returns the full catalogue to every signed-in role', async () => {
    const body = await catalog(ownerToken);
    expect(body.version).toBeGreaterThan(0);
    expect(body.settings.name).toBeTypeOf('string');
    expect(body.settings.currency).toBe('UGX');
    expect(body.categories.length).toBeGreaterThanOrEqual(4);
    expect(body.products.length).toBeGreaterThanOrEqual(8);
    expect(body.payment_methods.length).toBeGreaterThanOrEqual(4);
    expect(body.tables.length).toBeGreaterThanOrEqual(8);
    expect(body.products.find((product) => product.name === 'Club Beer')).toMatchObject({
      price: 4_000,
      tax_rate_bp: 1_800,
      barcode: '8900000000011',
    });

    const cashierBody = await catalog(cashierToken);
    expect(cashierBody.version).toBe(body.version);
    expect(cashierBody.products.length).toBe(body.products.length);
  });

  it('allows owners and managers to manage the catalogue but not cashiers', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/categories',
      headers: bearer(cashierToken),
      payload: { name: 'Cashier Category' },
    });
    expect(forbidden.statusCode).toBe(403);
    expect((forbidden.json() as ApiErrorBody).error.code).toBe('FORBIDDEN');

    const categoryId = await createCategory(managerToken, `Manager ${randomUUID().slice(0, 8)}`);
    const product = await createProduct(managerToken, categoryId);

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE entity_id = ANY($1::uuid[]) AND action IN ('category.created', 'product.created')`,
      [[categoryId, product.id]],
    );
    expect(new Set(audit.rows.map((row) => row.action))).toEqual(
      new Set(['category.created', 'product.created']),
    );

    const ownerCategory = await app.inject({
      method: 'POST',
      url: '/api/v1/categories',
      headers: bearer(ownerToken),
      payload: { name: `Owner ${randomUUID().slice(0, 8)}` },
    });
    expect(ownerCategory.statusCode).toBe(201);
  });

  it('serves only rows changed since a version and advances the version', async () => {
    const before = await catalog();
    const categoryId = await createCategory(managerToken, `Delta ${randomUUID().slice(0, 8)}`);
    const product = await createProduct(managerToken, categoryId, { price: 7_500 });

    const delta = await catalog(managerToken, before.version);
    expect(delta.version).toBeGreaterThan(before.version);
    expect(delta.categories).toHaveLength(1);
    expect(delta.categories[0]?.id).toBe(categoryId);
    expect(delta.products).toHaveLength(1);
    expect(delta.products[0]).toMatchObject({ id: product.id, price: 7_500 });
    expect(delta.payment_methods).toHaveLength(0);
    expect(delta.tables).toHaveLength(0);

    const afterCreateVersion = delta.version;
    const update = await app.inject({
      method: 'PATCH',
      url: `/api/v1/products/${product.id}`,
      headers: bearer(managerToken),
      payload: { price: 8_000, active: false },
    });
    expect(update.statusCode).toBe(200);

    const priceDelta = await catalog(managerToken, afterCreateVersion);
    expect(priceDelta.products).toHaveLength(1);
    expect(priceDelta.products[0]).toMatchObject({ id: product.id, price: 8_000, active: false });
    expect(priceDelta.categories).toHaveLength(0);

    const future = await catalog(managerToken, priceDelta.version + 100);
    expect(future.categories).toHaveLength(0);
    expect(future.products).toHaveLength(0);
  });

  it('validates barcodes, category ownership, category cycles and archiving', async () => {
    const existing = await catalog();
    const beers = existing.categories.find((category) => category.name === 'Beers');
    expect(beers).toBeDefined();

    const duplicateBarcode = await app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: bearer(managerToken),
      payload: {
        category_id: beers!.id,
        name: 'Duplicate Barcode',
        price: 1_000,
        barcode: '8900000000011',
      },
    });
    expect(duplicateBarcode.statusCode).toBe(409);
    expect((duplicateBarcode.json() as ApiErrorBody).error.code).toBe('BARCODE_TAKEN');

    const blankBarcodeA = await createProduct(managerToken, beers!.id, { barcode: '   ' });
    const blankBarcodeB = await createProduct(managerToken, beers!.id, { barcode: '' });
    expect(blankBarcodeA.id).not.toBe(blankBarcodeB.id);

    const otherBusiness = await pool.query<{ business_id: string; category_id: string }>(
      `WITH business AS (
         INSERT INTO businesses (name) VALUES ('Other Bar') RETURNING id
       ), category AS (
         INSERT INTO categories (business_id, name)
         SELECT id, 'Other Category' FROM business RETURNING id, business_id
       )
       SELECT business_id, id AS category_id FROM category`,
    );
    const foreign = otherBusiness.rows[0];
    expect(foreign).toBeDefined();

    const crossTenant = await app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: bearer(managerToken),
      payload: {
        category_id: foreign!.category_id,
        name: 'Cross Tenant Product',
        price: 1_000,
      },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect((crossTenant.json() as ApiErrorBody).error.code).toBe('NOT_FOUND');

    const crossTenantUpdate = await app.inject({
      method: 'PATCH',
      url: `/api/v1/categories/${foreign!.category_id}`,
      headers: bearer(managerToken),
      payload: { name: 'Hijacked Category' },
    });
    expect(crossTenantUpdate.statusCode).toBe(404);
    expect((crossTenantUpdate.json() as ApiErrorBody).error.code).toBe('NOT_FOUND');

    const categoryId = await createCategory(managerToken, `Archive ${randomUUID().slice(0, 8)}`);
    const product = await createProduct(managerToken, categoryId);

    const archiveWithProducts = await app.inject({
      method: 'PATCH',
      url: `/api/v1/categories/${categoryId}`,
      headers: bearer(managerToken),
      payload: { active: false },
    });
    expect(archiveWithProducts.statusCode).toBe(409);
    expect((archiveWithProducts.json() as ApiErrorBody).error.code).toBe(
      'CATEGORY_HAS_ACTIVE_PRODUCTS',
    );

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/products/${product.id}`,
      headers: bearer(managerToken),
      payload: { active: false },
    });
    const archiveAfterProducts = await app.inject({
      method: 'PATCH',
      url: `/api/v1/categories/${categoryId}`,
      headers: bearer(managerToken),
      payload: { active: false },
    });
    expect(archiveAfterProducts.statusCode).toBe(200);

    const restoreIntoArchivedCategory = await app.inject({
      method: 'PATCH',
      url: `/api/v1/products/${product.id}`,
      headers: bearer(managerToken),
      payload: { active: true },
    });
    expect(restoreIntoArchivedCategory.statusCode).toBe(400);

    const parentId = await createCategory(managerToken, `Parent ${randomUUID().slice(0, 8)}`);
    const child = await app.inject({
      method: 'POST',
      url: '/api/v1/categories',
      headers: bearer(managerToken),
      payload: { name: `Child ${randomUUID().slice(0, 8)}`, parent_id: parentId },
    });
    expect(child.statusCode).toBe(201);
    const childId = (child.json() as { category: { id: string } }).category.id;

    const cycle = await app.inject({
      method: 'PATCH',
      url: `/api/v1/categories/${parentId}`,
      headers: bearer(managerToken),
      payload: { parent_id: childId },
    });
    expect(cycle.statusCode).toBe(400);
    expect((cycle.json() as ApiErrorBody).error.code).toBe('VALIDATION_FAILED');

    const inactive = await createCategory(managerToken, `Inactive ${randomUUID().slice(0, 8)}`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/categories/${inactive}`,
      headers: bearer(managerToken),
      payload: { active: false },
    });
    const inactiveProduct = await app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: bearer(managerToken),
      payload: { category_id: inactive, name: 'Hidden Product', price: 1_000 },
    });
    expect(inactiveProduct.statusCode).toBe(400);
  });

  it('keeps one cash method and unique table and method names', async () => {
    const secondCash = await app.inject({
      method: 'POST',
      url: '/api/v1/payment-methods',
      headers: bearer(managerToken),
      payload: { name: 'Cash Two', kind: 'cash', is_cash: true },
    });
    expect(secondCash.statusCode).toBe(409);
    expect((secondCash.json() as ApiErrorBody).error.code).toBe('CASH_METHOD_ALREADY_SET');

    const invalidCash = await app.inject({
      method: 'POST',
      url: '/api/v1/payment-methods',
      headers: bearer(managerToken),
      payload: {
        name: 'Cash With Reference',
        kind: 'cash',
        is_cash: true,
        requires_reference: true,
      },
    });
    expect(invalidCash.statusCode).toBe(400);

    const method = await app.inject({
      method: 'POST',
      url: '/api/v1/payment-methods',
      headers: bearer(managerToken),
      payload: { name: `Bank ${randomUUID().slice(0, 8)}`, kind: 'card', requires_reference: true },
    });
    expect(method.statusCode).toBe(201);

    const methodName = (method.json() as { payment_method: { name: string } }).payment_method.name;
    const duplicateMethod = await app.inject({
      method: 'POST',
      url: '/api/v1/payment-methods',
      headers: bearer(managerToken),
      payload: { name: methodName, kind: 'other' },
    });
    expect(duplicateMethod.statusCode).toBe(409);
    expect((duplicateMethod.json() as ApiErrorBody).error.code).toBe('NAME_TAKEN');

    const table = await app.inject({
      method: 'POST',
      url: '/api/v1/tables',
      headers: bearer(managerToken),
      payload: { name: `T-${randomUUID().slice(0, 8)}`, floor_name: 'Patio' },
    });
    expect(table.statusCode).toBe(201);

    const duplicateTable = await app.inject({
      method: 'POST',
      url: '/api/v1/tables',
      headers: bearer(managerToken),
      payload: { name: 'T1' },
    });
    expect(duplicateTable.statusCode).toBe(409);
    expect((duplicateTable.json() as ApiErrorBody).error.code).toBe('NAME_TAKEN');
  });

  it('imports CSV products row by row and reports bad rows', async () => {
    const barcode = `CSV-${randomUUID().slice(0, 8)}`;
    const csv = [
      'name,category,price,tax_rate_bp,barcode,track_stock,active,color',
      `Imported Lager,Beers,5000,1800,${barcode},false,true,#c98b2e`,
      'Bad Price,Beers,12.50,1800,,false,true,',
      'Missing Category,No Such Category,5000,1800,,false,true,',
      'Duplicate Barcode,Beers,5000,1800,8900000000011,false,true,',
    ].join('\n');

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/products/import',
      headers: { ...bearer(managerToken), 'content-type': 'text/csv' },
      payload: csv,
    });
    expect(response.statusCode).toBe(200);
    const result = response.json() as CsvImportResult;
    expect(result.imported).toBe(1);
    expect(result.total).toBe(4);
    expect(result.errors).toHaveLength(3);
    expect(result.errors.map((error) => error.code).sort()).toEqual(
      ['BARCODE_TAKEN', 'CATEGORY_NOT_FOUND', 'INVALID_PRICE'].sort(),
    );

    const full = await catalog();
    expect(full.products.find((product) => product.barcode === barcode)).toMatchObject({
      name: 'Imported Lager',
      price: 5_000,
      tax_rate_bp: 1_800,
      color: '#c98b2e',
    });

    const cashierImport = await app.inject({
      method: 'POST',
      url: '/api/v1/products/import',
      headers: { ...bearer(cashierToken), 'content-type': 'text/csv' },
      payload: 'name,category,price\nNope,Beers,1000',
    });
    expect(cashierImport.statusCode).toBe(403);

    const missingHeader = await app.inject({
      method: 'POST',
      url: '/api/v1/products/import',
      headers: { ...bearer(managerToken), 'content-type': 'text/csv' },
      payload: 'name,category\nNo Price,Beers',
    });
    expect(missingHeader.statusCode).toBe(400);
  });
});
