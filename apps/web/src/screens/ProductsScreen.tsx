import type { CatalogProduct, CatalogResponse, CsvImportResult } from '@barpos/shared';
import { formatUgx } from '@barpos/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { checkboxValue, nullableText, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '../ui';

interface ProductForm {
  category_id: string;
  name: string;
  family: string;
  price: string;
  tax_rate_bp: string;
  barcode: string;
  track_stock: boolean;
  color: string;
  image_url: string;
  sort_order: string;
  active: boolean;
}

const emptyForm: ProductForm = {
  category_id: '',
  name: '',
  family: '',
  price: '',
  tax_rate_bp: '0',
  barcode: '',
  track_stock: false,
  color: '',
  image_url: '',
  sort_order: '0',
  active: true,
};

interface ProductPayload {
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
}

const csvExample =
  'name,category,price,tax_rate_bp,barcode,family,track_stock,color,image_url,sort_order,active\n' +
  'Mojito,Cocktails,10000,1800,,,false,#b33a5b,,7,true';

export function ProductsScreen({
  catalog,
  canManage,
}: {
  catalog: CatalogResponse;
  canManage: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<CatalogProduct | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);

  const save = useMutation({
    mutationFn: async (payload: ProductPayload) => {
      if (editing === null) {
        return apiFetch('/products', { method: 'POST', body: payload });
      }
      return apiFetch(`/products/${editing.id}`, { method: 'PATCH', body: payload });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setEditing(null);
      setForm(emptyForm);
      setError(null);
    },
  });

  const toggle = useMutation({
    mutationFn: (product: CatalogProduct) =>
      apiFetch(`/products/${product.id}`, {
        method: 'PATCH',
        body: { active: !product.active },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setError(null);
    },
    onError: (toggleError) => setError(describeError(toggleError)),
  });

  const importCsv = useMutation({
    mutationFn: (csv: string) =>
      apiFetch<CsvImportResult>('/products/import', {
        method: 'POST',
        rawBody: csv,
        headers: { 'content-type': 'text/csv' },
      }),
    onSuccess: (result) => {
      setImportResult(result);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
    onError: (importError) => setError(describeError(importError)),
  });

  const categoryById = new Map(catalog.categories.map((category) => [category.id, category]));

  function startEdit(product: CatalogProduct): void {
    setEditing(product);
    setError(null);
    setForm({
      category_id: product.category_id,
      name: product.name,
      family: product.family ?? '',
      price: String(product.price),
      tax_rate_bp: String(product.tax_rate_bp),
      barcode: product.barcode ?? '',
      track_stock: product.track_stock,
      color: product.color ?? '',
      image_url: product.image_url ?? '',
      sort_order: String(product.sort_order),
      active: product.active,
    });
  }

  function resetForm(): void {
    setEditing(null);
    setForm(emptyForm);
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);

    if (form.category_id.length === 0) {
      setError('Choose a category for the product.');
      return;
    }
    if (form.name.trim().length === 0) {
      setError('Product name is required.');
      return;
    }
    const price = wholeNumberOrNull(form.price);
    if (price === null) {
      setError('Price must be a whole number of UGX.');
      return;
    }
    const taxRate = wholeNumberOrNull(form.tax_rate_bp);
    if (taxRate === null || taxRate > 10_000) {
      setError('Tax rate must be a whole number between 0 and 10000 bp.');
      return;
    }
    const sortOrder = wholeNumberOrNull(form.sort_order);
    if (sortOrder === null) {
      setError('Sort order must be a non-negative whole number.');
      return;
    }

    save.mutate({
      category_id: form.category_id,
      name: form.name.trim(),
      family: nullableText(form.family),
      price,
      tax_rate_bp: taxRate,
      barcode: nullableText(form.barcode),
      track_stock: form.track_stock,
      color: nullableText(form.color),
      image_url: nullableText(form.image_url),
      sort_order: sortOrder,
      active: form.active,
    });
  }

  function importFile(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (file === undefined) {
      return;
    }
    setError(null);
    setImportResult(null);
    file
      .text()
      .then((text) => importCsv.mutate(text))
      .catch((fileError: unknown) => setError(describeError(fileError)));
    event.target.value = '';
  }

  const needle = search.trim().toLowerCase();
  const products = catalog.products.filter((product) => {
    if (needle.length === 0) {
      return true;
    }
    const categoryName = categoryById.get(product.category_id)?.name ?? '';
    return [product.name, product.barcode ?? '', product.family ?? '', categoryName]
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });

  const mutationError = save.error === null ? null : describeError(save.error);
  const importError = importCsv.error === null ? null : describeError(importCsv.error);

  return (
    <div className="screen">
      <PageHeader
        title="Products"
        description="Prices are whole UGX and already include tax. Tax rates use basis points."
      />

      <ErrorBanner message={error ?? mutationError ?? importError} />

      <div className="workspace">
        <section className="panel">
          <div className="panel-heading panel-heading-wrap">
            <div>
              <h3>Menu items</h3>
              <span className="muted">
                {products.length} shown of {catalog.products.length}
              </span>
            </div>
            <input
              className="search-input"
              type="search"
              placeholder="Search name, barcode or family"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          {products.length === 0 ? (
            <EmptyState>No products match. Create a product or change the search.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Price</th>
                    <th>Tax</th>
                    <th>Barcode</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id}>
                      <td>
                        <div className="cell-with-swatch">
                          <span
                            className="swatch"
                            style={{ backgroundColor: product.color ?? '#6b7280' }}
                          />
                          <div>
                            <strong>{product.name}</strong>
                            <span className="subtle">
                              {product.family ?? 'No family'}
                              {product.track_stock ? ' · Stock tracked' : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>{categoryById.get(product.category_id)?.name ?? 'Missing category'}</td>
                      <td>{formatUgx(product.price)}</td>
                      <td>{(product.tax_rate_bp / 100).toLocaleString('en-UG')}%</td>
                      <td className="mono">{product.barcode ?? '—'}</td>
                      <td>
                        <StatusPill active={product.active} />
                      </td>
                      <td>
                        {canManage ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => startEdit(product)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              disabled={toggle.isPending}
                              onClick={() => toggle.mutate(product)}
                            >
                              {product.active ? 'Archive' : 'Restore'}
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {canManage ? (
          <div className="side-column">
            <form className="panel form-panel" onSubmit={submit}>
              <div className="panel-heading">
                <h3>{editing === null ? 'New product' : 'Edit product'}</h3>
                {editing === null ? null : (
                  <button type="button" className="link-button" onClick={resetForm}>
                    Cancel
                  </button>
                )}
              </div>

              <label className="field">
                <span>Name</span>
                <input
                  required
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </label>
              <div className="field-grid">
                <label className="field">
                  <span>Category</span>
                  <select
                    required
                    value={form.category_id}
                    onChange={(event) => setForm({ ...form, category_id: event.target.value })}
                  >
                    <option value="">Choose...</option>
                    {catalog.categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                        {category.active ? '' : ' (archived)'}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Family</span>
                  <input
                    value={form.family}
                    onChange={(event) => setForm({ ...form, family: event.target.value })}
                  />
                </label>
              </div>
              <div className="field-grid">
                <label className="field">
                  <span>Price (UGX)</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={form.price}
                    onChange={(event) => setForm({ ...form, price: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Tax rate (bp)</span>
                  <input
                    type="number"
                    min="0"
                    max="10000"
                    step="1"
                    value={form.tax_rate_bp}
                    onChange={(event) => setForm({ ...form, tax_rate_bp: event.target.value })}
                  />
                </label>
              </div>
              <div className="field-grid">
                <label className="field">
                  <span>Barcode</span>
                  <input
                    value={form.barcode}
                    onChange={(event) => setForm({ ...form, barcode: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Sort order</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={form.sort_order}
                    onChange={(event) => setForm({ ...form, sort_order: event.target.value })}
                  />
                </label>
              </div>
              <div className="field-grid">
                <label className="field">
                  <span>Colour</span>
                  <input
                    type="color"
                    value={form.color === '' ? '#2e8bc0' : form.color}
                    onChange={(event) => setForm({ ...form, color: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Image URL</span>
                  <input
                    value={form.image_url}
                    onChange={(event) => setForm({ ...form, image_url: event.target.value })}
                  />
                </label>
              </div>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={form.track_stock}
                  onChange={(event) => setForm({ ...form, track_stock: checkboxValue(event) })}
                />
                <span>Track stock</span>
              </label>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(event) => setForm({ ...form, active: checkboxValue(event) })}
                />
                <span>Active on the till</span>
              </label>

              <button type="submit" className="button button-primary" disabled={save.isPending}>
                {save.isPending
                  ? 'Saving...'
                  : editing === null
                    ? 'Create product'
                    : 'Save changes'}
              </button>
            </form>

            <section className="panel">
              <div className="panel-heading">
                <h3>Import products</h3>
                <span className="muted">CSV</span>
              </div>
              <p className="muted">
                Categories are matched by name. Rows are imported one at a time and bad rows are
                reported without stopping the rest.
              </p>
              <label className="field">
                <span>CSV file</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={importFile}
                  disabled={importCsv.isPending}
                />
              </label>
              <pre className="code-block">{csvExample}</pre>
              {importResult === null ? null : (
                <div className="import-result">
                  <strong>
                    Imported {importResult.imported} of {importResult.total} rows.
                  </strong>
                  {importResult.errors.length === 0 ? null : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Row</th>
                            <th>Problem</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importResult.errors.map((rowError) => (
                            <tr key={`${rowError.row}-${rowError.code}-${rowError.field ?? ''}`}>
                              <td>{rowError.row}</td>
                              <td>
                                <strong>{rowError.code}</strong>
                                <span className="subtle">{rowError.message}</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}
