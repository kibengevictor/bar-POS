import {
  calcLine,
  formatUgx,
  sumUgx,
  type CatalogProduct,
  type CatalogResponse,
  type OpenOrdersResult,
  type OrderLineSummary,
  type OrderSummary,
  type RegisterSummary,
  type SessionSummary,
  type SyncOrderResult,
} from '@barpos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { nullableText, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader } from '../ui';

const REGISTER_KEY = 'barpos.registerId';
const NONE_TABLE = '';

interface CartLine {
  id: string;
  productId: string;
  name: string;
  unitPrice: number;
  taxRateBp: number;
  qty: number;
  discountBp: number;
  note: string;
}

interface TenderLine {
  id: string;
  methodId: string;
  amount: string;
  reference: string;
}

function newId(): string {
  return crypto.randomUUID();
}

function moneyInput(value: number): string {
  return value === 0 ? '' : String(value);
}

function lineFromOrder(line: OrderLineSummary): CartLine {
  return {
    id: line.id,
    productId: line.product_id,
    name: line.name_snapshot,
    unitPrice: line.unit_price,
    taxRateBp: line.tax_rate_bp,
    qty: line.qty,
    discountBp: line.discount_bp,
    note: line.note ?? '',
  };
}

function cartMath(lines: CartLine[]): { total: number; taxTotal: number; discountTotal: number } {
  let total = 0;
  let taxTotal = 0;
  let discountTotal = 0;
  for (const line of lines) {
    const result = calcLine({
      unitPrice: line.unitPrice,
      qty: line.qty,
      discountBp: line.discountBp,
      taxRateBp: line.taxRateBp,
    });
    total = sumUgx([total, result.lineTotal]);
    taxTotal = sumUgx([taxTotal, result.lineTax]);
    discountTotal = sumUgx([discountTotal, line.unitPrice * line.qty - result.lineTotal]);
  }
  return { total, taxTotal, discountTotal };
}

export function SaleScreen({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const queryClient = useQueryClient();
  const [registerId, setRegisterId] = useState(
    () => window.localStorage.getItem(REGISTER_KEY) ?? '',
  );
  const [categoryId, setCategoryId] = useState('all');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [orderVersion, setOrderVersion] = useState<number | undefined>(undefined);
  const [existingPaidTotal, setExistingPaidTotal] = useState(0);
  const [locked, setLocked] = useState(false);
  const [tableId, setTableId] = useState(NONE_TABLE);
  const [tabName, setTabName] = useState('');
  const [note, setNote] = useState('');
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [tenders, setTenders] = useState<TenderLine[]>([]);
  const [receipt, setReceipt] = useState<OrderSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const registersQuery = useQuery({
    queryKey: ['registers'],
    queryFn: () => apiFetch<{ registers: RegisterSummary[] }>('/registers'),
  });

  const registers = registersQuery.data?.registers ?? [];
  const activeRegisters = registers.filter((register) => register.active);

  useEffect(() => {
    const data = registersQuery.data;
    if (data === undefined) {
      return;
    }
    const current = data.registers.find((register) => register.id === registerId);
    if (current?.active === true) {
      return;
    }
    const first = data.registers.find((register) => register.active);
    if (first !== undefined) {
      setRegisterId(first.id);
      window.localStorage.setItem(REGISTER_KEY, first.id);
    }
  }, [registerId, registersQuery.data]);

  const sessionQuery = useQuery({
    queryKey: ['session-current', registerId],
    queryFn: () =>
      apiFetch<{ session: SessionSummary | null }>(
        `/sessions/current?register_id=${encodeURIComponent(registerId)}`,
      ),
    enabled: registerId.length > 0,
  });
  const session = sessionQuery.data?.session ?? null;

  const openOrdersQuery = useQuery({
    queryKey: ['orders-open', session?.id],
    queryFn: () =>
      apiFetch<OpenOrdersResult>(`/orders/open?session_id=${encodeURIComponent(session!.id)}`),
    enabled: session !== null && session.status === 'open',
  });
  const openOrders = openOrdersQuery.data?.orders ?? [];

  const products = catalog.products.filter((product) => product.active);
  const categories = catalog.categories.filter((category) => category.active);
  const filteredProducts = products.filter((product) => {
    if (categoryId !== 'all' && product.category_id !== categoryId) {
      return false;
    }
    const needle = search.trim().toLowerCase();
    if (needle.length === 0) {
      return true;
    }
    return (
      product.name.toLowerCase().includes(needle) ||
      (product.barcode ?? '').toLowerCase().includes(needle)
    );
  });

  const methods = catalog.payment_methods.filter((method) => method.active);
  const cashMethod = methods.find((method) => method.is_cash) ?? methods[0] ?? null;
  const tables = catalog.tables.filter((table) => table.active);
  const totals = useMemo(() => cartMath(cart), [cart]);
  const amountDue = Math.max(0, totals.total - existingPaidTotal);
  const tenderTotal = tenders.reduce((sum, tender) => {
    const amount = wholeNumberOrNull(tender.amount);
    return sum + (amount ?? 0);
  }, 0);
  const liveChange = Math.max(0, tenderTotal - amountDue);

  const sync = useMutation({
    mutationFn: (payload: { withPayments: boolean }) => {
      const lines = cart.map((line) => ({
        id: line.id,
        product_id: line.productId,
        qty: line.qty,
        discount_bp: line.discountBp,
        note: nullableText(line.note),
      }));
      const paymentPayload = payload.withPayments
        ? tenders
            .map((tender) => {
              const amount = wholeNumberOrNull(tender.amount);
              if (amount === null || amount <= 0) {
                return null;
              }
              return {
                id: tender.id,
                payment_method_id: tender.methodId,
                amount,
                reference: nullableText(tender.reference),
              };
            })
            .filter((payment): payment is NonNullable<typeof payment> => payment !== null)
        : [];
      return apiFetch<SyncOrderResult>('/orders/sync', {
        method: 'POST',
        body: {
          order: {
            id: orderId ?? newId(),
            session_id: session!.id,
            table_id: tableId === NONE_TABLE ? null : tableId,
            tab_name: nullableText(tabName),
            note: nullableText(note),
            ...(orderVersion === undefined ? {} : { version: orderVersion }),
            lines,
          },
          payments: paymentPayload,
        },
      });
    },
    onSuccess: (result, variables) => {
      const order = result.order;
      setOrderId(order.id);
      setOrderVersion(order.version);
      setExistingPaidTotal(order.paid_total);
      setLocked(order.payments.some((payment) => !payment.is_change));
      setError(null);
      setPaymentsOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
      void queryClient.invalidateQueries({ queryKey: ['session-preview', session?.id] });
      if (order.status === 'paid') {
        setReceipt(order);
        setCart([]);
        setTenders([]);
        setNotice(null);
      } else if (variables.withPayments) {
        setNotice(`${formatUgx(amountDue - tenderTotal)} is still due.`);
      } else {
        setNotice(`Saved as open order at ${formatUgx(order.total)}.`);
      }
    },
    onError: (mutationError) => {
      setError(describeError(mutationError));
    },
  });

  const cancel = useMutation({
    mutationFn: (id: string) => {
      const reason = window.prompt('Why is this order being cancelled?')?.trim() ?? '';
      if (reason.length === 0) {
        throw new Error('A cancellation reason is required.');
      }
      return apiFetch<{ order: OrderSummary }>(`/orders/${id}/cancel`, {
        method: 'POST',
        body: { reason },
      });
    },
    onSuccess: (result) => {
      if (orderId === result.order.id) {
        resetSale();
      }
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
      setError(null);
    },
    onError: (mutationError) => setError(describeError(mutationError)),
  });

  function resetSale(): void {
    setCart([]);
    setOrderId(null);
    setOrderVersion(undefined);
    setExistingPaidTotal(0);
    setLocked(false);
    setTableId(NONE_TABLE);
    setTabName('');
    setNote('');
    setTenders([]);
    setPaymentsOpen(false);
    setNotice(null);
    setError(null);
  }

  function chooseRegister(id: string): void {
    setRegisterId(id);
    window.localStorage.setItem(REGISTER_KEY, id);
    resetSale();
  }

  function addProduct(product: CatalogProduct): void {
    if (locked) {
      setError('This order already has payments and its lines cannot be changed.');
      return;
    }
    setNotice(null);
    setCart((current) => {
      const existing = current.find((line) => line.productId === product.id);
      if (existing !== undefined) {
        return current.map((line) =>
          line.productId === product.id ? { ...line, qty: line.qty + 1 } : line,
        );
      }
      return [
        ...current,
        {
          id: newId(),
          productId: product.id,
          name: product.name,
          unitPrice: product.price,
          taxRateBp: product.tax_rate_bp,
          qty: 1,
          discountBp: 0,
          note: '',
        },
      ];
    });
  }

  function setQty(lineId: string, delta: number): void {
    if (locked) {
      return;
    }
    setCart((current) =>
      current
        .map((line) => (line.id === lineId ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0),
    );
  }

  function removeLine(lineId: string): void {
    if (locked) {
      return;
    }
    setCart((current) => current.filter((line) => line.id !== lineId));
  }

  function setDiscount(lineId: string, percent: string): void {
    if (locked) {
      return;
    }
    const parsed = Number(percent);
    const basisPoints = Number.isFinite(parsed)
      ? Math.max(0, Math.min(10_000, Math.round(parsed * 100)))
      : 0;
    setCart((current) =>
      current.map((line) => (line.id === lineId ? { ...line, discountBp: basisPoints } : line)),
    );
  }

  function setLineNote(lineId: string, value: string): void {
    if (locked) {
      return;
    }
    setCart((current) =>
      current.map((line) => (line.id === lineId ? { ...line, note: value } : line)),
    );
  }

  function resumeOrder(order: OrderSummary): void {
    if (cart.length > 0 && orderId !== order.id) {
      const confirmed = window.confirm('Replace the current sale with this open order?');
      if (!confirmed) {
        return;
      }
    }
    setOrderId(order.id);
    setOrderVersion(order.version);
    setExistingPaidTotal(order.paid_total);
    setLocked(order.payments.some((payment) => !payment.is_change));
    setTableId(order.table_id ?? NONE_TABLE);
    setTabName(order.tab_name ?? '');
    setNote(order.note ?? '');
    setCart(order.lines.filter((line) => line.voided_at === null).map(lineFromOrder));
    setPaymentsOpen(false);
    setTenders([]);
    setReceipt(null);
    setError(null);
    setNotice(
      order.paid_total > 0
        ? `Resumed ${formatUgx(order.paid_total)} already paid. ${formatUgx(
            Math.max(0, order.total - order.paid_total),
          )} remains.`
        : 'Open order resumed.',
    );
  }

  function submitSave(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (cart.length === 0) {
      setError('Add at least one product.');
      return;
    }
    if (tableId === NONE_TABLE && tabName.trim().length === 0) {
      setError('Choose a table or enter a tab name before saving an open order.');
      return;
    }
    sync.mutate({ withPayments: false });
  }

  function openPayment(): void {
    setError(null);
    if (cart.length === 0) {
      setError('Add at least one product.');
      return;
    }
    if (methods.length === 0) {
      setError('No active payment methods are configured.');
      return;
    }
    setTenders([
      {
        id: newId(),
        methodId: cashMethod?.id ?? '',
        amount: moneyInput(amountDue),
        reference: '',
      },
    ]);
    setPaymentsOpen(true);
  }

  function submitPayment(): void {
    setError(null);
    if (tenders.some((tender) => tender.methodId.length === 0)) {
      setError('Choose a payment method for every payment.');
      return;
    }
    if (tenders.some((tender) => (wholeNumberOrNull(tender.amount) ?? 0) <= 0)) {
      setError('Every payment must be a positive whole amount.');
      return;
    }
    sync.mutate({ withPayments: true });
  }

  function addTender(): void {
    const remaining = Math.max(0, amountDue - tenderTotal);
    setTenders((current) => [
      ...current,
      {
        id: newId(),
        methodId: cashMethod?.id ?? '',
        amount: moneyInput(remaining),
        reference: '',
      },
    ]);
  }

  function updateTender(id: string, patch: Partial<TenderLine>): void {
    setTenders((current) =>
      current.map((tender) => (tender.id === id ? { ...tender, ...patch } : tender)),
    );
  }

  const selectedRegister = registers.find((register) => register.id === registerId) ?? null;

  if (receipt !== null) {
    return (
      <div className="screen">
        <PageHeader
          title="Sale complete"
          description={`Receipt ${receipt.receipt_no ?? '—'} · ${receipt.register_name}`}
          actions={
            <button type="button" className="button button-primary" onClick={resetSale}>
              New sale
            </button>
          }
        />
        <div className="panel receipt-panel">
          <div className="receipt-header">
            <span className="eyebrow">Paid</span>
            <strong>{receipt.receipt_no}</strong>
            <span className="muted">
              {new Date(receipt.paid_at ?? receipt.created_at).toLocaleString()}
            </span>
          </div>
          <div className="receipt-lines">
            {receipt.lines
              .filter((line) => line.voided_at === null)
              .map((line) => (
                <div key={line.id} className="receipt-line">
                  <span>
                    {line.qty} × {line.name_snapshot}
                  </span>
                  <strong>{formatUgx(line.line_total)}</strong>
                </div>
              ))}
          </div>
          <div className="receipt-totals">
            <div>
              <span>Total</span>
              <strong>{formatUgx(receipt.total)}</strong>
            </div>
            <div>
              <span>Paid</span>
              <strong>{formatUgx(receipt.paid_total)}</strong>
            </div>
            <div>
              <span>Change</span>
              <strong>{formatUgx(receipt.change_total)}</strong>
            </div>
            <div>
              <span>Tax included</span>
              <strong>{formatUgx(receipt.tax_total)}</strong>
            </div>
          </div>
          <div className="receipt-payments">
            {receipt.payments.map((payment) => (
              <div key={payment.id}>
                <span>
                  {payment.payment_method_name}
                  {payment.reference === null ? '' : ` · ${payment.reference}`}
                </span>
                <strong>{formatUgx(payment.amount)}</strong>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <PageHeader
        title="Sell"
        description="Build an order, keep it open, or take split payments and close the sale."
        actions={
          <label className="field inline-field">
            <span>Register</span>
            <select
              value={registerId}
              onChange={(event) => chooseRegister(event.target.value)}
              disabled={activeRegisters.length === 0}
            >
              {activeRegisters.length === 0 ? <option value="">No active registers</option> : null}
              {activeRegisters.map((register) => (
                <option key={register.id} value={register.id}>
                  {register.name}
                </option>
              ))}
            </select>
          </label>
        }
      />

      <ErrorBanner message={error} />
      {notice === null ? null : <div className="alert alert-info">{notice}</div>}
      {registersQuery.isError ? (
        <ErrorBanner message={describeError(registersQuery.error)} />
      ) : null}
      {sessionQuery.isError ? <ErrorBanner message={describeError(sessionQuery.error)} /> : null}

      {registersQuery.isLoading || sessionQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading the register...</p>
        </div>
      ) : activeRegisters.length === 0 ? (
        <EmptyState>No active registers. Ask an owner or manager to set one up.</EmptyState>
      ) : session === null || session.status !== 'open' ? (
        <div className="panel">
          <div className="panel-body">
            <h3>No open session on {selectedRegister?.name ?? 'this register'}</h3>
            <p className="muted">
              Open a shift with opening cash before selling. Payments and cash movements are tied to
              that session.
            </p>
            <button
              type="button"
              className="button button-primary"
              onClick={() => {
                window.location.hash = 'register';
              }}
            >
              Open the register
            </button>
          </div>
        </div>
      ) : (
        <div className="sale-layout">
          <section className="panel sale-products">
            <div className="panel-heading panel-heading-wrap">
              <div>
                <h3>Products</h3>
                <span className="muted">
                  {session.number} · {filteredProducts.length} available
                </span>
              </div>
              <input
                className="search-input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search product or barcode"
                aria-label="Search products"
              />
            </div>
            <div className="category-strip">
              <button
                type="button"
                className={categoryId === 'all' ? 'chip chip-active' : 'chip'}
                onClick={() => setCategoryId('all')}
              >
                All
              </button>
              {categories.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className={categoryId === category.id ? 'chip chip-active' : 'chip'}
                  onClick={() => setCategoryId(category.id)}
                >
                  {category.name}
                </button>
              ))}
            </div>
            {filteredProducts.length === 0 ? (
              <EmptyState>No products match this search.</EmptyState>
            ) : (
              <div className="product-grid">
                {filteredProducts.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    className="product-tile"
                    onClick={() => addProduct(product)}
                    disabled={locked}
                  >
                    <strong>{product.name}</strong>
                    <span>{formatUgx(product.price)}</span>
                    {product.track_stock ? <small>Tracked</small> : null}
                  </button>
                ))}
              </div>
            )}
          </section>

          <aside className="sale-side">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>{orderId === null ? 'Current sale' : 'Open order'}</h3>
                  <span className="muted">
                    {locked ? 'Lines locked after payment' : `${cart.length} line(s)`}
                  </span>
                </div>
                <button
                  type="button"
                  className="button button-small"
                  onClick={resetSale}
                  disabled={cart.length === 0 && orderId === null}
                >
                  Clear
                </button>
              </div>
              <div className="panel-body">
                <div className="field-grid">
                  <label className="field">
                    <span>Table</span>
                    <select
                      value={tableId}
                      onChange={(event) => setTableId(event.target.value)}
                      disabled={locked}
                    >
                      <option value={NONE_TABLE}>No table</option>
                      {tables.map((table) => (
                        <option key={table.id} value={table.id}>
                          {table.name}
                          {table.floor_name === null ? '' : ` · ${table.floor_name}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Tab name</span>
                    <input
                      value={tabName}
                      onChange={(event) => setTabName(event.target.value)}
                      placeholder="e.g. Brian"
                      disabled={locked}
                    />
                  </label>
                </div>
                <label className="field">
                  <span>Note</span>
                  <input
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="Optional order note"
                    disabled={locked}
                  />
                </label>
              </div>

              {cart.length === 0 ? (
                <EmptyState>Tap products to start a sale.</EmptyState>
              ) : (
                <div className="cart-lines">
                  {cart.map((line) => (
                    <div key={line.id} className="cart-line">
                      <div className="cart-line-top">
                        <div>
                          <strong>{line.name}</strong>
                          <span className="muted">
                            {formatUgx(line.unitPrice)} · tax {line.taxRateBp / 100}%
                          </span>
                        </div>
                        <strong>
                          {formatUgx(
                            calcLine({
                              unitPrice: line.unitPrice,
                              qty: line.qty,
                              discountBp: line.discountBp,
                              taxRateBp: line.taxRateBp,
                            }).lineTotal,
                          )}
                        </strong>
                      </div>
                      <div className="cart-line-controls">
                        <div className="qty-control">
                          <button
                            type="button"
                            className="button button-small"
                            onClick={() => setQty(line.id, -1)}
                            disabled={locked}
                          >
                            −
                          </button>
                          <span>{line.qty}</span>
                          <button
                            type="button"
                            className="button button-small"
                            onClick={() => setQty(line.id, 1)}
                            disabled={locked}
                          >
                            +
                          </button>
                        </div>
                        <label className="compact-field">
                          <span>Discount %</span>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            value={line.discountBp === 0 ? '' : line.discountBp / 100}
                            onChange={(event) => setDiscount(line.id, event.target.value)}
                            disabled={locked}
                          />
                        </label>
                        <input
                          className="line-note"
                          value={line.note}
                          onChange={(event) => setLineNote(line.id, event.target.value)}
                          placeholder="Line note"
                          disabled={locked}
                        />
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => removeLine(line.id)}
                          disabled={locked}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="sale-totals">
                <div>
                  <span>Discount</span>
                  <strong>{formatUgx(totals.discountTotal)}</strong>
                </div>
                <div>
                  <span>Tax included</span>
                  <strong>{formatUgx(totals.taxTotal)}</strong>
                </div>
                <div className="sale-total">
                  <span>Total</span>
                  <strong>{formatUgx(totals.total)}</strong>
                </div>
                {existingPaidTotal === 0 ? null : (
                  <div>
                    <span>Already paid</span>
                    <strong>{formatUgx(existingPaidTotal)}</strong>
                  </div>
                )}
                <div className="sale-due">
                  <span>Amount due</span>
                  <strong>{formatUgx(amountDue)}</strong>
                </div>
              </div>

              <div className="sale-actions">
                <form onSubmit={submitSave}>
                  <button
                    type="submit"
                    className="button button-wide"
                    disabled={sync.isPending || cart.length === 0 || locked}
                  >
                    Save open
                  </button>
                </form>
                <button
                  type="button"
                  className="button button-primary button-wide"
                  onClick={openPayment}
                  disabled={sync.isPending || cart.length === 0}
                >
                  Pay {formatUgx(amountDue)}
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Open orders</h3>
                  <span className="muted">{openOrders.length} in this session</span>
                </div>
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => void openOrdersQuery.refetch()}
                >
                  Refresh
                </button>
              </div>
              {openOrdersQuery.isError ? (
                <div className="panel-body">
                  <ErrorBanner message={describeError(openOrdersQuery.error)} />
                </div>
              ) : openOrders.length === 0 ? (
                <EmptyState>No open tabs or tables.</EmptyState>
              ) : (
                <div className="open-order-list">
                  {openOrders.map((order) => (
                    <div key={order.id} className="open-order">
                      <div>
                        <strong>{order.tab_name ?? order.table_name ?? 'Walk-in'}</strong>
                        <span className="muted">
                          {order.lines.filter((line) => line.voided_at === null).length} line(s) ·{' '}
                          {formatUgx(order.total)}
                          {order.paid_total > 0 ? ` · ${formatUgx(order.paid_total)} paid` : ''}
                        </span>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => resumeOrder(order)}
                        >
                          Resume
                        </button>
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => cancel.mutate(order.id)}
                          disabled={cancel.isPending}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </aside>
        </div>
      )}

      {paymentsOpen ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-label="Take payment">
            <div className="panel-heading">
              <div>
                <h3>Take payment</h3>
                <span className="muted">{formatUgx(amountDue)} due</span>
              </div>
              <button type="button" className="link-button" onClick={() => setPaymentsOpen(false)}>
                Close
              </button>
            </div>
            <div className="modal-body">
              <ErrorBanner message={error} />
              {tenders.map((tender) => {
                const method = methods.find((item) => item.id === tender.methodId);
                return (
                  <div className="tender-row" key={tender.id}>
                    <label className="field">
                      <span>Method</span>
                      <select
                        value={tender.methodId}
                        onChange={(event) =>
                          updateTender(tender.id, { methodId: event.target.value })
                        }
                      >
                        {methods.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Amount</span>
                      <input
                        inputMode="numeric"
                        value={tender.amount}
                        onChange={(event) =>
                          updateTender(tender.id, { amount: event.target.value })
                        }
                        placeholder="0"
                      />
                    </label>
                    <label className="field">
                      <span>
                        {method?.requires_reference ? 'Reference (required)' : 'Reference'}
                      </span>
                      <input
                        value={tender.reference}
                        onChange={(event) =>
                          updateTender(tender.id, { reference: event.target.value })
                        }
                        placeholder={
                          method?.requires_reference ? 'MoMo or card reference' : 'Optional'
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        setTenders((current) =>
                          current.length === 1
                            ? current
                            : current.filter((item) => item.id !== tender.id),
                        )
                      }
                      disabled={tenders.length === 1}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
              <div className="tender-summary">
                <div>
                  <span>Due</span>
                  <strong>{formatUgx(amountDue)}</strong>
                </div>
                <div>
                  <span>Tendered</span>
                  <strong>{formatUgx(tenderTotal)}</strong>
                </div>
                <div>
                  <span>Change</span>
                  <strong>{formatUgx(liveChange)}</strong>
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="button" onClick={addTender}>
                  Add split payment
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={submitPayment}
                  disabled={sync.isPending}
                >
                  {sync.isPending ? 'Saving...' : 'Complete sale'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
