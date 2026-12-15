import type {
  CatalogResponse,
  OrderLookupResult,
  OrderSummary,
  RefundOrderResult,
  RegisterSummary,
  SessionSummary,
} from '@barpos/shared';
import { calcLine, formatUgx, sumUgx } from '@barpos/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { useAuth } from '../auth';
import { CACHE_KEYS, readCache, writeCache } from '../cache';
import { nullableText, wholeNumberOrNull } from '../forms';
import { printReceiptToAgent } from '../printAgent';
import { buildOrderPrintJob } from '../printing';
import { EmptyState, ErrorBanner, PageHeader } from '../ui';

const REGISTER_KEY = 'barpos.registerId';

interface LineInput {
  qty: string;
  restock: boolean;
}

function formatTimestamp(value: string | null): string {
  return value === null ? '—' : new Date(value).toLocaleString();
}

function lineRefundTotal(
  line: OrderSummary['lines'][number],
  qty: number,
): { total: number; tax: number } {
  const result = calcLine({
    unitPrice: line.unit_price,
    qty: -qty,
    discountBp: line.discount_bp,
    taxRateBp: line.tax_rate_bp,
  });
  return { total: result.lineTotal, tax: result.lineTax };
}

export function RefundsScreen({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const { user } = useAuth();
  const businessId = user?.business_id ?? '';
  const [registerId, setRegisterId] = useState(
    () => window.localStorage.getItem(REGISTER_KEY) ?? '',
  );
  const [receiptNo, setReceiptNo] = useState('');
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [refundId, setRefundId] = useState<string | null>(null);
  const [lineInputs, setLineInputs] = useState<Record<string, LineInput>>({});
  const [reason, setReason] = useState('');
  const [methodId, setMethodId] = useState('');
  const [reference, setReference] = useState('');
  const [result, setResult] = useState<OrderSummary | null>(null);
  const [originalReceiptNo, setOriginalReceiptNo] = useState<string | null>(null);
  const [printerBusy, setPrinterBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const registersCacheKey = CACHE_KEYS.registers(businessId);
  const registersQuery = useQuery({
    queryKey: ['registers', businessId],
    queryFn: () => apiFetch<{ registers: RegisterSummary[] }>('/registers'),
    initialData: () =>
      businessId.length === 0
        ? undefined
        : (readCache<{ registers: RegisterSummary[] }>(registersCacheKey) ?? undefined),
  });

  const registers = registersQuery.data?.registers ?? [];
  const activeRegisters = registers.filter((register) => register.active);

  useEffect(() => {
    if (registersQuery.data !== undefined && businessId.length > 0) {
      writeCache(registersCacheKey, registersQuery.data);
    }
  }, [businessId.length, registersCacheKey, registersQuery.data]);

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

  const sessionCacheKey = CACHE_KEYS.session(businessId, registerId);
  const sessionQuery = useQuery({
    queryKey: ['session-current', registerId],
    queryFn: () =>
      apiFetch<{ session: SessionSummary | null }>(
        `/sessions/current?register_id=${encodeURIComponent(registerId)}`,
      ),
    initialData: () =>
      businessId.length === 0 || registerId.length === 0
        ? undefined
        : (readCache<{ session: SessionSummary | null }>(sessionCacheKey) ?? undefined),
    enabled: registerId.length > 0,
  });

  useEffect(() => {
    if (sessionQuery.data !== undefined && businessId.length > 0 && registerId.length > 0) {
      writeCache(sessionCacheKey, sessionQuery.data);
    }
  }, [businessId.length, registerId, sessionCacheKey, sessionQuery.data]);

  const session = sessionQuery.data?.session ?? null;
  const methods = catalog.payment_methods.filter((method) => method.active);
  const cashMethod = methods.find((method) => method.is_cash) ?? methods[0] ?? null;
  const selectedMethod = methods.find((method) => method.id === methodId) ?? cashMethod;
  const selectedRegister = registers.find((register) => register.id === registerId) ?? null;

  const lookup = useMutation({
    mutationFn: (receipt: string) =>
      apiFetch<OrderLookupResult>(`/orders/lookup?receipt_no=${encodeURIComponent(receipt)}`),
    onSuccess: (data) => {
      setOrder(data.order);
      setRefundId(crypto.randomUUID());
      setResult(null);
      setOriginalReceiptNo(data.order.receipt_no);
      setError(null);
      setNotice(null);
      setReason('');
      setReference('');
      setLineInputs(
        Object.fromEntries(
          data.order.lines
            .filter(
              (line) => line.voided_at === null && line.qty > 0 && line.qty - line.refunded_qty > 0,
            )
            .map((line) => [line.id, { qty: '', restock: true }]),
        ),
      );
    },
    onError: (lookupError) => {
      setOrder(null);
      setRefundId(null);
      setResult(null);
      setOriginalReceiptNo(null);
      setError(describeError(lookupError));
    },
  });

  const refund = useMutation({
    mutationFn: (payload: {
      id: string;
      session_id: string;
      payment_method_id: string;
      reference: string | null;
      reason: string;
      lines: Array<{ original_line_id: string; qty: number; restock: boolean }>;
    }) =>
      apiFetch<RefundOrderResult>(`/orders/${order!.id}/refund`, {
        method: 'POST',
        body: payload,
      }),
    onSuccess: (data) => {
      setResult(data.order);
      setError(null);
      setNotice(`Refund ${data.order.receipt_no ?? ''} recorded.`);
      setOrder(null);
      setRefundId(null);
    },
    onError: (refundError) => setError(describeError(refundError)),
  });

  const selectedLines = useMemo(() => {
    if (order === null) {
      return [];
    }
    return order.lines
      .map((line) => {
        const input = lineInputs[line.id];
        const qty = wholeNumberOrNull(input?.qty ?? '') ?? 0;
        return { line, qty, restock: input?.restock ?? true };
      })
      .filter((line) => line.qty > 0);
  }, [lineInputs, order]);

  const refundTotal = useMemo(
    () => sumUgx(selectedLines.map(({ line, qty }) => lineRefundTotal(line, qty).total)),
    [selectedLines],
  );

  function chooseRegister(id: string): void {
    setRegisterId(id);
    window.localStorage.setItem(REGISTER_KEY, id);
    setOrder(null);
    setRefundId(null);
    setResult(null);
    setOriginalReceiptNo(null);
    setLineInputs({});
    setError(null);
    setNotice(null);
  }

  function submitLookup(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (receiptNo.trim().length === 0) {
      setError('Enter the receipt number to find the original sale.');
      return;
    }
    lookup.mutate(receiptNo.trim());
  }

  function setLineQty(lineId: string, value: string): void {
    setLineInputs((current) => ({
      ...current,
      [lineId]: {
        qty: value,
        restock: current[lineId]?.restock ?? true,
      },
    }));
  }

  function setLineRestock(lineId: string, restock: boolean): void {
    setLineInputs((current) => ({
      ...current,
      [lineId]: {
        qty: current[lineId]?.qty ?? '',
        restock,
      },
    }));
  }

  function fillRemaining(): void {
    if (order === null) {
      return;
    }
    setLineInputs(
      Object.fromEntries(
        order.lines
          .filter((line) => line.voided_at === null && line.qty > 0)
          .map((line) => [
            line.id,
            {
              qty: String(Math.max(0, line.qty - line.refunded_qty)),
              restock: lineInputs[line.id]?.restock ?? true,
            },
          ]),
      ),
    );
  }

  function submitRefund(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (order === null || refundId === null) {
      setError('Find a paid order first.');
      return;
    }
    if (order.status !== 'paid') {
      setError('Only paid orders can be refunded.');
      return;
    }
    if (order.refund_of_order_id !== null) {
      setError('Refund orders cannot be refunded again.');
      return;
    }
    if (session === null || session.status !== 'open') {
      setError('Open a register session before recording a refund.');
      return;
    }
    if (selectedLines.length === 0) {
      setError('Choose at least one quantity to refund.');
      return;
    }
    if (reason.trim().length === 0) {
      setError('A refund reason is required.');
      return;
    }
    if (selectedMethod === null) {
      setError('No active payment method is configured.');
      return;
    }
    if (selectedMethod.requires_reference && reference.trim().length === 0) {
      setError(`${selectedMethod.name} requires a reference.`);
      return;
    }

    for (const { line, qty } of selectedLines) {
      if (qty > line.qty - line.refunded_qty) {
        setError(`Refund quantity for ${line.name_snapshot} is above the remaining sold quantity.`);
        return;
      }
    }

    refund.mutate({
      id: refundId,
      session_id: session.id,
      payment_method_id: selectedMethod.id,
      reference: nullableText(reference),
      reason: reason.trim(),
      lines: selectedLines.map(({ line, qty, restock }) => ({
        original_line_id: line.id,
        qty,
        restock,
      })),
    });
  }

  async function printRefund(): Promise<void> {
    if (result === null) {
      return;
    }
    setPrinterBusy(true);
    setError(null);
    try {
      await printReceiptToAgent(
        buildOrderPrintJob(result, catalog.settings, {
          kind: 'refund',
          originalReceiptNo,
          refundReason: result.note ?? reason,
        }),
      );
      setNotice('Refund receipt sent to the printer.');
    } catch (printError) {
      setError(
        printError instanceof Error
          ? printError.message
          : 'The refund receipt could not be printed.',
      );
    } finally {
      setPrinterBusy(false);
    }
  }

  function resetRefund(): void {
    setResult(null);
    setOrder(null);
    setRefundId(null);
    setOriginalReceiptNo(null);
    setReceiptNo('');
    setLineInputs({});
    setReason('');
    setReference('');
    setError(null);
    setNotice(null);
  }

  if (result !== null) {
    const total = Math.abs(result.total);
    return (
      <div className="screen">
        <PageHeader
          title="Refund recorded"
          description={`Refund receipt ${result.receipt_no ?? '—'} · original ${result.refund_of_order_id ?? ''}`}
          actions={
            <>
              <button
                type="button"
                className="button"
                onClick={() => void printRefund()}
                disabled={printerBusy}
              >
                {printerBusy ? 'Printing...' : 'Print to printer'}
              </button>
              <button type="button" className="button" onClick={() => window.print()}>
                Browser print
              </button>
              <button type="button" className="button button-primary" onClick={resetRefund}>
                New refund
              </button>
            </>
          }
        />
        <ErrorBanner message={error} />
        {notice === null ? null : <div className="alert alert-info">{notice}</div>}
        <div className="panel receipt-panel">
          <div className="receipt-brand">
            <strong>{catalog.settings.receipt_header ?? catalog.settings.name}</strong>
            {catalog.settings.address === null ? null : <span>{catalog.settings.address}</span>}
            {catalog.settings.phone === null ? null : <span>{catalog.settings.phone}</span>}
            {catalog.settings.tin === null ? null : <span>TIN {catalog.settings.tin}</span>}
          </div>
          <div className="receipt-header">
            <span className="eyebrow">Refund · {result.register_name}</span>
            <strong>{result.receipt_no}</strong>
            <span className="muted">{formatTimestamp(result.paid_at ?? result.created_at)}</span>
          </div>
          <div className="receipt-lines">
            {result.lines.map((line) => (
              <div key={line.id} className="receipt-line">
                <span>
                  {Math.abs(line.qty)} × {line.name_snapshot}
                </span>
                <strong>{formatUgx(Math.abs(line.line_total))}</strong>
              </div>
            ))}
          </div>
          <div className="receipt-totals">
            <div>
              <span>Refunded</span>
              <strong>{formatUgx(total)}</strong>
            </div>
            <div>
              <span>Tax included</span>
              <strong>{formatUgx(Math.abs(result.tax_total))}</strong>
            </div>
          </div>
          <div className="receipt-payments">
            {result.payments.map((payment) => (
              <div key={payment.id}>
                <span>
                  {payment.payment_method_name}
                  {payment.reference === null ? '' : ` · ${payment.reference}`}
                </span>
                <strong>{formatUgx(Math.abs(payment.amount))}</strong>
              </div>
            ))}
          </div>
          <div className="receipt-foot">
            <span>{catalog.settings.receipt_footer ?? 'Thank you.'}</span>
            <span>Refund reason: {result.note ?? '—'}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <PageHeader
        title="Refunds"
        description="Find a paid receipt, choose the returned quantities, and record the refund in the open session."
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

      {registersQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading registers...</p>
        </div>
      ) : activeRegisters.length === 0 ? (
        <EmptyState>No active registers. Ask an owner or manager to set one up.</EmptyState>
      ) : sessionQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading the register session...</p>
        </div>
      ) : session === null || session.status !== 'open' ? (
        <div className="panel">
          <div className="panel-body">
            <h3>No open session on {selectedRegister?.name ?? 'this register'}</h3>
            <p className="muted">
              Refunds reduce the cash in the session where they happen. Open a shift first.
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
        <>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Find the original sale</h3>
                <span className="muted">
                  {session.number} on {session.register_name}
                </span>
              </div>
            </div>
            <div className="panel-body">
              <form className="inline-form" onSubmit={submitLookup}>
                <label className="field">
                  <span>Receipt number</span>
                  <input
                    value={receiptNo}
                    onChange={(event) => setReceiptNo(event.target.value)}
                    placeholder="R-000001"
                  />
                </label>
                <button type="submit" className="button button-primary" disabled={lookup.isPending}>
                  {lookup.isPending ? 'Looking up...' : 'Find order'}
                </button>
              </form>
            </div>
          </section>

          {order === null ? null : (
            <form onSubmit={submitRefund}>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h3>Order {order.receipt_no ?? '—'}</h3>
                    <span className="muted">
                      {formatTimestamp(order.paid_at)} · {order.register_name} ·{' '}
                      {order.tab_name ?? order.table_name ?? 'Walk-in'}
                    </span>
                  </div>
                  <button type="button" className="button button-small" onClick={fillRemaining}>
                    Fill remaining
                  </button>
                </div>
                {order.status !== 'paid' || order.refund_of_order_id !== null ? (
                  <div className="panel-body">
                    <div className="alert alert-error">
                      {order.status !== 'paid'
                        ? 'This order is not paid, so it cannot be refunded.'
                        : 'This is already a refund order and cannot be refunded again.'}
                    </div>
                  </div>
                ) : order.lines.filter((line) => line.qty > 0).length === 0 ? (
                  <EmptyState>This order has no positive sale lines.</EmptyState>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table refund-table">
                      <thead>
                        <tr>
                          <th>Product</th>
                          <th>Sold</th>
                          <th>Already refunded</th>
                          <th>Refund qty</th>
                          <th>Restock</th>
                          <th>Refund value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.lines
                          .filter((line) => line.voided_at === null && line.qty > 0)
                          .map((line) => {
                            const remaining = line.qty - line.refunded_qty;
                            const qty = wholeNumberOrNull(lineInputs[line.id]?.qty ?? '') ?? 0;
                            const value = lineRefundTotal(line, qty).total;
                            return (
                              <tr key={line.id}>
                                <td>
                                  <strong>{line.name_snapshot}</strong>
                                  <span className="muted">
                                    {formatUgx(line.unit_price)} · tax {line.tax_rate_bp / 100}%
                                  </span>
                                </td>
                                <td>{line.qty}</td>
                                <td>{line.refunded_qty}</td>
                                <td>
                                  <input
                                    className="qty-input"
                                    type="number"
                                    min="0"
                                    max={remaining}
                                    step="1"
                                    value={lineInputs[line.id]?.qty ?? ''}
                                    onChange={(event) => setLineQty(line.id, event.target.value)}
                                    disabled={remaining <= 0}
                                    placeholder="0"
                                  />
                                  <span className="muted">of {remaining}</span>
                                </td>
                                <td>
                                  <label className="checkbox-field">
                                    <input
                                      type="checkbox"
                                      checked={lineInputs[line.id]?.restock ?? true}
                                      onChange={(event) =>
                                        setLineRestock(line.id, event.target.checked)
                                      }
                                    />
                                    <span>Return to stock</span>
                                  </label>
                                </td>
                                <td>{formatUgx(Math.abs(value))}</td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h3>Refund details</h3>
                    <span className="muted">The refund is recorded as a new paid order.</span>
                  </div>
                </div>
                <div className="panel-body">
                  <div className="field-grid">
                    <label className="field">
                      <span>Reason</span>
                      <input
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Spilled, wrong item, customer return..."
                      />
                    </label>
                    <label className="field">
                      <span>Refund method</span>
                      <select
                        value={selectedMethod?.id ?? ''}
                        onChange={(event) => setMethodId(event.target.value)}
                      >
                        {methods.map((method) => (
                          <option key={method.id} value={method.id}>
                            {method.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>
                        {selectedMethod?.requires_reference ? 'Reference (required)' : 'Reference'}
                      </span>
                      <input
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                        placeholder={
                          selectedMethod?.requires_reference
                            ? 'Refund transaction reference'
                            : 'Optional'
                        }
                      />
                    </label>
                  </div>
                  <div className="refund-actions">
                    <span className="muted">
                      {selectedLines.length} line(s) selected · refund{' '}
                      <strong>{formatUgx(Math.abs(refundTotal))}</strong>
                    </span>
                    <button
                      type="submit"
                      className="button button-primary"
                      disabled={
                        refund.isPending ||
                        order === null ||
                        order.status !== 'paid' ||
                        order.refund_of_order_id !== null ||
                        selectedLines.length === 0
                      }
                    >
                      {refund.isPending ? 'Refunding...' : 'Record refund'}
                    </button>
                  </div>
                </div>
              </section>
            </form>
          )}
        </>
      )}
    </div>
  );
}
