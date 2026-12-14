import type {
  CatalogResponse,
  StockItemMovementResult,
  StockItemSummary,
  StockItemsResult,
  StockMovementInput,
  StockMovementSummary,
  StockMovementsResult,
  StockRecipeResult,
} from '@barpos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '../ui';

type StockTab = 'items' | 'recipes';
type EntryKind = 'receipt' | 'adjustment' | 'wastage' | 'stock_take';

interface ItemForm {
  name: string;
  base_unit: 'ml' | 'g' | 'unit';
  opening_quantity: string;
  reorder_level: string;
}

interface EditForm {
  name: string;
  reorder_level: string;
  active: boolean;
}

interface RecipeRow {
  key: string;
  stock_item_id: string;
  quantity: string;
}

const emptyItemForm: ItemForm = {
  name: '',
  base_unit: 'unit',
  opening_quantity: '0',
  reorder_level: '0',
};

const ENTRY_KINDS: ReadonlyArray<{ id: EntryKind; label: string; reason: string }> = [
  { id: 'receipt', label: 'Receipt', reason: 'Stock received' },
  { id: 'adjustment', label: 'Adjustment', reason: 'Stock count correction' },
  { id: 'wastage', label: 'Wastage', reason: 'Spillage or breakage' },
  { id: 'stock_take', label: 'Stock take', reason: 'Stock take' },
];

const DECIMAL_PATTERN = /^\d{1,11}(?:\.\d{1,3})?$/;
const SIGNED_DECIMAL_PATTERN = /^-?\d{1,11}(?:\.\d{1,3})?$/;

function quantityText(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return value;
  }
  return parsed.toLocaleString('en-UG', { maximumFractionDigits: 3 });
}

function quantityIsZero(value: string): boolean {
  return /^-?0+(?:\.0+)?$/.test(value.trim());
}

function movementLabel(kind: StockMovementSummary['kind']): string {
  if (kind === 'refund_return') {
    return 'Refund return';
  }
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function emptyRecipeRow(): RecipeRow {
  return { key: crypto.randomUUID(), stock_item_id: '', quantity: '' };
}

export function StockScreen({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<StockTab>('items');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState<ItemForm>(emptyItemForm);
  const [editForm, setEditForm] = useState<EditForm>({
    name: '',
    reorder_level: '0',
    active: true,
  });
  const [entryKind, setEntryKind] = useState<EntryKind>('receipt');
  const [entryQuantity, setEntryQuantity] = useState('');
  const [entryReason, setEntryReason] = useState('Stock received');
  const [entryId, setEntryId] = useState(() => crypto.randomUUID());
  const [pageError, setPageError] = useState<string | null>(null);
  const [recipeProductId, setRecipeProductId] = useState('');
  const [recipeRows, setRecipeRows] = useState<RecipeRow[]>([emptyRecipeRow()]);

  const itemsQuery = useQuery({
    queryKey: ['stock-items'],
    queryFn: () => apiFetch<StockItemsResult>('/stock-items'),
  });

  const selectedItem =
    selectedId === null
      ? null
      : (itemsQuery.data?.items.find((item) => item.id === selectedId) ?? null);

  const movementsQuery = useQuery({
    queryKey: ['stock-movements', selectedId],
    queryFn: () =>
      apiFetch<StockMovementsResult>(`/stock-items/${selectedId ?? ''}/movements?limit=100`),
    enabled: selectedId !== null,
  });

  const trackedProducts = catalog.products
    .filter((product) => product.track_stock)
    .sort((left, right) => {
      if (left.active !== right.active) {
        return left.active ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });
  const activeProductId = recipeProductId || (trackedProducts[0]?.id ?? '');

  const recipeQuery = useQuery({
    queryKey: ['product-recipe', activeProductId],
    queryFn: () => apiFetch<StockRecipeResult>(`/products/${activeProductId}/recipe`),
    enabled: tab === 'recipes' && activeProductId.length > 0,
  });

  useEffect(() => {
    if (recipeQuery.data === undefined || recipeQuery.data.recipe.product_id !== activeProductId) {
      return;
    }
    const rows = recipeQuery.data.recipe.items.map((item) => ({
      key: item.id,
      stock_item_id: item.stock_item_id,
      quantity: item.quantity,
    }));
    setRecipeRows(rows.length === 0 ? [emptyRecipeRow()] : rows);
  }, [activeProductId, recipeQuery.data]);

  const createItem = useMutation({
    mutationFn: (payload: ItemForm) =>
      apiFetch<StockItemMovementResult>('/stock-items', { method: 'POST', body: payload }),
    onSuccess: (result) => {
      setItemForm(emptyItemForm);
      setSelectedId(result.item.id);
      setEditForm({
        name: result.item.name,
        reorder_level: result.item.reorder_level,
        active: result.item.active,
      });
      setEntryKind('receipt');
      setEntryQuantity('');
      setEntryReason('Stock received');
      setEntryId(crypto.randomUUID());
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['stock-items'] });
    },
  });

  const updateItem = useMutation({
    mutationFn: (payload: { id: string; body: EditForm }) =>
      apiFetch<{ item: StockItemSummary }>(`/stock-items/${payload.id}`, {
        method: 'PATCH',
        body: payload.body,
      }),
    onSuccess: () => {
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['stock-items'] });
    },
  });

  const recordMovement = useMutation({
    mutationFn: (payload: { id: string; body: StockMovementInput }) =>
      apiFetch<StockItemMovementResult>(`/stock-items/${payload.id}/movements`, {
        method: 'POST',
        body: payload.body,
      }),
    onSuccess: (result) => {
      setEntryQuantity('');
      setEntryId(crypto.randomUUID());
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['stock-items'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-movements', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['report'] });
      if (result.movement === null) {
        setPageError('The counted quantity already matches the stock level.');
      }
    },
  });

  const saveRecipe = useMutation({
    mutationFn: (payload: {
      productId: string;
      items: Array<{ stock_item_id: string; quantity: string }>;
    }) =>
      apiFetch<StockRecipeResult>(`/products/${payload.productId}/recipe`, {
        method: 'PUT',
        body: { items: payload.items },
      }),
    onSuccess: () => {
      setPageError(null);
      void queryClient.invalidateQueries({ queryKey: ['product-recipe', activeProductId] });
    },
  });

  function chooseItem(item: StockItemSummary): void {
    setSelectedId(item.id);
    setEditForm({
      name: item.name,
      reorder_level: item.reorder_level,
      active: item.active,
    });
    setEntryKind('receipt');
    setEntryQuantity('');
    setEntryReason('Stock received');
    setEntryId(crypto.randomUUID());
    setPageError(null);
  }

  function submitCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setPageError(null);
    if (itemForm.name.trim().length === 0) {
      setPageError('Stock item name is required.');
      return;
    }
    if (!DECIMAL_PATTERN.test(itemForm.opening_quantity.trim())) {
      setPageError('Opening quantity must have at most three decimal places.');
      return;
    }
    if (!DECIMAL_PATTERN.test(itemForm.reorder_level.trim())) {
      setPageError('Reorder level must have at most three decimal places.');
      return;
    }
    createItem.mutate({
      ...itemForm,
      name: itemForm.name.trim(),
      opening_quantity: itemForm.opening_quantity.trim(),
      reorder_level: itemForm.reorder_level.trim(),
    });
  }

  function submitEdit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (selectedItem === null) {
      return;
    }
    setPageError(null);
    if (editForm.name.trim().length === 0) {
      setPageError('Stock item name is required.');
      return;
    }
    if (!DECIMAL_PATTERN.test(editForm.reorder_level.trim())) {
      setPageError('Reorder level must have at most three decimal places.');
      return;
    }
    updateItem.mutate({
      id: selectedItem.id,
      body: {
        name: editForm.name.trim(),
        reorder_level: editForm.reorder_level.trim(),
        active: editForm.active,
      },
    });
  }

  function changeEntryKind(kind: EntryKind): void {
    setEntryKind(kind);
    const preset = ENTRY_KINDS.find((entry) => entry.id === kind);
    setEntryReason(preset?.reason ?? '');
    setEntryQuantity('');
    setEntryId(crypto.randomUUID());
    setPageError(null);
  }

  function submitMovement(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (selectedItem === null) {
      return;
    }
    setPageError(null);
    const quantity = entryQuantity.trim();
    const reason = entryReason.trim();

    if (entryKind === 'stock_take') {
      if (!DECIMAL_PATTERN.test(quantity)) {
        setPageError('Counted quantity must be zero or more, with at most three decimals.');
        return;
      }
      if (reason.length === 0) {
        setPageError('Add a reason for the stock take.');
        return;
      }
      recordMovement.mutate({
        id: selectedItem.id,
        body: {
          id: entryId,
          kind: 'stock_take',
          counted_quantity: quantity,
          reason,
        },
      });
      return;
    }

    if (!SIGNED_DECIMAL_PATTERN.test(quantity)) {
      setPageError('Quantity must have at most three decimal places.');
      return;
    }
    if (quantityIsZero(quantity)) {
      setPageError('Quantity cannot be zero.');
      return;
    }
    if (entryKind !== 'adjustment' && quantity.startsWith('-')) {
      setPageError('Receipts and wastage use a positive quantity.');
      return;
    }
    if (reason.length === 0) {
      setPageError('Add a reason for this stock movement.');
      return;
    }

    if (entryKind === 'receipt') {
      recordMovement.mutate({
        id: selectedItem.id,
        body: { id: entryId, kind: 'receipt', quantity, reason },
      });
    } else if (entryKind === 'adjustment') {
      recordMovement.mutate({
        id: selectedItem.id,
        body: { id: entryId, kind: 'adjustment', quantity, reason },
      });
    } else {
      recordMovement.mutate({
        id: selectedItem.id,
        body: { id: entryId, kind: 'wastage', quantity, reason },
      });
    }
  }

  function addRecipeRow(): void {
    setRecipeRows((rows) => [...rows, emptyRecipeRow()]);
  }

  function updateRecipeRow(key: string, patch: Partial<RecipeRow>): void {
    setRecipeRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function removeRecipeRow(key: string): void {
    setRecipeRows((rows) => {
      const next = rows.filter((row) => row.key !== key);
      return next.length === 0 ? [emptyRecipeRow()] : next;
    });
  }

  function submitRecipe(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setPageError(null);
    if (activeProductId.length === 0) {
      setPageError('Choose a stock-tracked product first.');
      return;
    }

    const items: Array<{ stock_item_id: string; quantity: string }> = [];
    const seen = new Set<string>();
    for (const row of recipeRows) {
      if (row.stock_item_id.length === 0 && row.quantity.trim().length === 0) {
        continue;
      }
      if (row.stock_item_id.length === 0) {
        setPageError('Choose a stock item for every recipe quantity.');
        return;
      }
      if (!DECIMAL_PATTERN.test(row.quantity.trim()) || quantityIsZero(row.quantity)) {
        setPageError(
          'Every recipe quantity must be greater than zero with at most three decimals.',
        );
        return;
      }
      if (seen.has(row.stock_item_id)) {
        setPageError('Each stock item can appear only once in a recipe.');
        return;
      }
      seen.add(row.stock_item_id);
      items.push({ stock_item_id: row.stock_item_id, quantity: row.quantity.trim() });
    }

    saveRecipe.mutate({ productId: activeProductId, items });
  }

  function clearRecipe(): void {
    if (activeProductId.length === 0) {
      return;
    }
    saveRecipe.mutate({ productId: activeProductId, items: [] });
  }

  const needle = search.trim().toLowerCase();
  const items = (itemsQuery.data?.items ?? []).filter((item) => {
    if (needle.length === 0) {
      return true;
    }
    return `${item.name} ${item.base_unit}`.toLowerCase().includes(needle);
  });
  const activeStockItems = (itemsQuery.data?.items ?? []).filter((item) => item.active);
  const productById = new Map(catalog.products.map((product) => [product.id, product]));
  const selectedProduct = productById.get(activeProductId) ?? null;
  const queryError = itemsQuery.error === null ? null : describeError(itemsQuery.error);

  return (
    <div className="screen">
      <PageHeader
        title="Stock and recipes"
        description="Track opening stock, receipts, wastage and counts, and set the recipe quantities deducted when a product is sold."
      />

      <ErrorBanner message={pageError ?? queryError} />

      <div className="category-strip stock-tabs">
        <button
          type="button"
          className={tab === 'items' ? 'chip chip-active' : 'chip'}
          onClick={() => setTab('items')}
        >
          Stock items
        </button>
        <button
          type="button"
          className={tab === 'recipes' ? 'chip chip-active' : 'chip'}
          onClick={() => setTab('recipes')}
        >
          Recipes
        </button>
      </div>

      {tab === 'items' ? (
        <>
          <div className="workspace">
            <section className="panel">
              <div className="panel-heading panel-heading-wrap">
                <div>
                  <h3>Stock levels</h3>
                  <span className="muted">
                    {items.length} shown of {itemsQuery.data?.items.length ?? 0}
                  </span>
                </div>
                <input
                  className="search-input"
                  type="search"
                  placeholder="Search stock items"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>

              {itemsQuery.isLoading ? (
                <div className="loading-panel">
                  <div className="spinner" />
                  <p>Loading stock...</p>
                </div>
              ) : items.length === 0 ? (
                <EmptyState>No stock items match. Create one on the right.</EmptyState>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>On hand</th>
                        <th>Reorder at</th>
                        <th>Status</th>
                        <th aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <strong>{item.name}</strong>
                            <span className="subtle">Measured in {item.base_unit}</span>
                          </td>
                          <td>
                            <strong>
                              {quantityText(item.on_hand)} {item.base_unit}
                            </strong>
                            {item.negative ? (
                              <span className="subtle stock-danger">Negative on hand</span>
                            ) : item.below_reorder ? (
                              <span className="subtle stock-warning">
                                At or below reorder level
                              </span>
                            ) : null}
                          </td>
                          <td>
                            {quantityText(item.reorder_level)} {item.base_unit}
                          </td>
                          <td>
                            <StatusPill active={item.active} />
                            {item.below_reorder ? (
                              <span className="pill pill-warn stock-pill">Low</span>
                            ) : null}
                          </td>
                          <td>
                            <div className="row-actions">
                              <button
                                type="button"
                                className="button button-small"
                                onClick={() => chooseItem(item)}
                              >
                                {selectedId === item.id ? 'Selected' : 'Open'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <div className="side-column">
              <form className="panel form-panel" onSubmit={submitCreate}>
                <div className="panel-heading">
                  <h3>New stock item</h3>
                </div>
                <label className="field">
                  <span>Name</span>
                  <input
                    value={itemForm.name}
                    onChange={(event) =>
                      setItemForm((form) => ({ ...form, name: event.target.value }))
                    }
                    placeholder="e.g. Gin"
                  />
                </label>
                <label className="field">
                  <span>Base unit</span>
                  <select
                    value={itemForm.base_unit}
                    onChange={(event) =>
                      setItemForm((form) => ({
                        ...form,
                        base_unit: event.target.value as ItemForm['base_unit'],
                      }))
                    }
                  >
                    <option value="unit">unit — whole bottles or pieces</option>
                    <option value="ml">ml — millilitres</option>
                    <option value="g">g — grams</option>
                  </select>
                </label>
                <div className="field-grid">
                  <label className="field">
                    <span>Opening stock</span>
                    <input
                      inputMode="decimal"
                      value={itemForm.opening_quantity}
                      onChange={(event) =>
                        setItemForm((form) => ({
                          ...form,
                          opening_quantity: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className="field">
                    <span>Reorder level</span>
                    <input
                      inputMode="decimal"
                      value={itemForm.reorder_level}
                      onChange={(event) =>
                        setItemForm((form) => ({
                          ...form,
                          reorder_level: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
                <ErrorBanner
                  message={createItem.error === null ? null : describeError(createItem.error)}
                />
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={createItem.isPending}
                >
                  {createItem.isPending ? 'Saving...' : 'Create stock item'}
                </button>
              </form>

              {selectedItem === null ? (
                <section className="panel">
                  <div className="panel-heading">
                    <h3>Record movement</h3>
                  </div>
                  <EmptyState>Select a stock item to edit it or record a movement.</EmptyState>
                </section>
              ) : (
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h3>{selectedItem.name}</h3>
                      <span className="muted">
                        {quantityText(selectedItem.on_hand)} {selectedItem.base_unit} on hand
                      </span>
                    </div>
                    <StatusPill active={selectedItem.active} />
                  </div>
                  <div className="panel-body">
                    <form className="stack" onSubmit={submitEdit}>
                      <label className="field">
                        <span>Name</span>
                        <input
                          value={editForm.name}
                          onChange={(event) =>
                            setEditForm((form) => ({ ...form, name: event.target.value }))
                          }
                        />
                      </label>
                      <div className="field-grid">
                        <label className="field">
                          <span>Reorder level</span>
                          <input
                            inputMode="decimal"
                            value={editForm.reorder_level}
                            onChange={(event) =>
                              setEditForm((form) => ({
                                ...form,
                                reorder_level: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Status</span>
                          <select
                            value={editForm.active ? 'active' : 'archived'}
                            onChange={(event) =>
                              setEditForm((form) => ({
                                ...form,
                                active: event.target.value === 'active',
                              }))
                            }
                          >
                            <option value="active">Active</option>
                            <option value="archived">Archived</option>
                          </select>
                        </label>
                      </div>
                      <button type="submit" className="button" disabled={updateItem.isPending}>
                        {updateItem.isPending ? 'Saving...' : 'Save stock item'}
                      </button>
                    </form>

                    <form className="stack" onSubmit={submitMovement}>
                      <label className="field">
                        <span>Movement</span>
                        <select
                          value={entryKind}
                          onChange={(event) => changeEntryKind(event.target.value as EntryKind)}
                        >
                          {ENTRY_KINDS.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {entry.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="field-grid">
                        <label className="field">
                          <span>
                            {entryKind === 'stock_take' ? 'Counted quantity' : 'Quantity'}
                          </span>
                          <input
                            inputMode="decimal"
                            value={entryQuantity}
                            onChange={(event) => setEntryQuantity(event.target.value)}
                            placeholder={entryKind === 'stock_take' ? '0' : '0.000'}
                          />
                        </label>
                        <label className="field">
                          <span>Reason</span>
                          <input
                            value={entryReason}
                            onChange={(event) => setEntryReason(event.target.value)}
                          />
                        </label>
                      </div>
                      <p className="muted">
                        {entryKind === 'adjustment'
                          ? 'Use a negative quantity to reduce stock.'
                          : entryKind === 'wastage'
                            ? 'Wastage is recorded as a negative movement.'
                            : entryKind === 'stock_take'
                              ? 'The server records the difference as an adjustment.'
                              : 'Receipts add stock to the current on-hand quantity.'}
                      </p>
                      <ErrorBanner
                        message={
                          recordMovement.error === null ? null : describeError(recordMovement.error)
                        }
                      />
                      <button
                        type="submit"
                        className="button button-primary"
                        disabled={recordMovement.isPending}
                      >
                        {recordMovement.isPending ? 'Recording...' : 'Record movement'}
                      </button>
                    </form>
                  </div>
                </section>
              )}
            </div>
          </div>

          <section className="panel stock-history">
            <div className="panel-heading">
              <div>
                <h3>Movement history</h3>
                <span className="muted">
                  {selectedItem === null ? 'No stock item selected' : selectedItem.name}
                </span>
              </div>
            </div>
            {selectedItem === null ? (
              <EmptyState>Select a stock item to see its movement history.</EmptyState>
            ) : movementsQuery.isLoading ? (
              <div className="loading-panel">
                <div className="spinner" />
                <p>Loading movements...</p>
              </div>
            ) : movementsQuery.isError ? (
              <div className="panel-body">
                <ErrorBanner message={describeError(movementsQuery.error)} />
              </div>
            ) : (movementsQuery.data?.movements.length ?? 0) === 0 ? (
              <EmptyState>No stock movements have been recorded yet.</EmptyState>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Kind</th>
                      <th>Quantity</th>
                      <th>Reason</th>
                      <th>By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movementsQuery.data?.movements.map((movement) => (
                      <tr key={movement.id}>
                        <td>{new Date(movement.created_at).toLocaleString()}</td>
                        <td>{movementLabel(movement.kind)}</td>
                        <td
                          className={
                            movement.quantity.startsWith('-') ? 'stock-danger' : 'stock-good'
                          }
                        >
                          {quantityText(movement.quantity)} {selectedItem.base_unit}
                        </td>
                        <td>{movement.reason ?? '—'}</td>
                        <td>{movement.created_by_name ?? 'System'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h3>Product recipes</h3>
              <span className="muted">
                Recipe quantities are deducted from stock when a paid order is saved.
              </span>
            </div>
          </div>

          {trackedProducts.length === 0 ? (
            <EmptyState>
              No products are stock-tracked yet. Turn on stock tracking on a product first.
            </EmptyState>
          ) : (
            <div className="panel-body">
              <div className="field-grid recipe-picker">
                <label className="field">
                  <span>Product</span>
                  <select
                    value={activeProductId}
                    onChange={(event) => {
                      setRecipeProductId(event.target.value);
                      setPageError(null);
                    }}
                  >
                    {trackedProducts.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name}
                        {product.active ? '' : ' (archived)'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="recipe-summary">
                  <span>Product status</span>
                  <strong>
                    {selectedProduct === null
                      ? 'Unknown'
                      : selectedProduct.active
                        ? 'Active'
                        : 'Archived'}
                  </strong>
                </div>
              </div>

              {recipeQuery.isLoading ? (
                <div className="loading-panel">
                  <div className="spinner" />
                  <p>Loading recipe...</p>
                </div>
              ) : recipeQuery.isError ? (
                <ErrorBanner message={describeError(recipeQuery.error)} />
              ) : (
                <form className="stack" onSubmit={submitRecipe}>
                  {recipeRows.map((row, index) => (
                    <div className="recipe-row" key={row.key}>
                      <label className="field">
                        <span>Stock item {index + 1}</span>
                        <select
                          value={row.stock_item_id}
                          onChange={(event) =>
                            updateRecipeRow(row.key, { stock_item_id: event.target.value })
                          }
                        >
                          <option value="">Choose stock item</option>
                          {activeStockItems.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({item.base_unit})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Quantity</span>
                        <input
                          inputMode="decimal"
                          value={row.quantity}
                          onChange={(event) =>
                            updateRecipeRow(row.key, { quantity: event.target.value })
                          }
                          placeholder="0.000"
                        />
                      </label>
                      <button
                        type="button"
                        className="button button-small"
                        onClick={() => removeRecipeRow(row.key)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}

                  <ErrorBanner
                    message={saveRecipe.error === null ? null : describeError(saveRecipe.error)}
                  />

                  <div className="recipe-actions">
                    <button type="button" className="button" onClick={addRecipeRow}>
                      Add stock item
                    </button>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="button"
                        onClick={clearRecipe}
                        disabled={saveRecipe.isPending}
                      >
                        Clear recipe
                      </button>
                      <button
                        type="submit"
                        className="button button-primary"
                        disabled={saveRecipe.isPending}
                      >
                        {saveRecipe.isPending ? 'Saving...' : 'Save recipe'}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
