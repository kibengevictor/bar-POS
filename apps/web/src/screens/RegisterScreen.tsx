import type {
  CashMovementSummary,
  CatalogResponse,
  ClosePreview,
  CloseSessionResult,
  RegisterSummary,
  SessionReport,
  SessionSummary,
} from '@barpos/shared';
import { formatUgx } from '@barpos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { PrinterPanel } from '../PrinterPanel';
import { useAuth } from '../auth';
import { nullableText, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader } from '../ui';
import { useOnlineStatus, useOutbox } from '../useOutbox';

const REGISTER_KEY = 'barpos.registerId';

function formatTimestamp(value: string | null): string {
  if (value === null) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

export function RegisterScreen({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const online = useOnlineStatus();
  const outboxQuery = useOutbox(user?.business_id ?? '');
  const unsentSales = outboxQuery.data?.length ?? 0;
  const outboxUnknown = outboxQuery.isLoading || outboxQuery.isError;
  const [registerId, setRegisterId] = useState(
    () => window.localStorage.getItem(REGISTER_KEY) ?? '',
  );
  const [error, setError] = useState<string | null>(null);
  const [openingCash, setOpeningCash] = useState('0');
  const [openingNote, setOpeningNote] = useState('');
  const [movementKind, setMovementKind] = useState<'in' | 'out'>('in');
  const [movementAmount, setMovementAmount] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [closingNote, setClosingNote] = useState('');
  const [report, setReport] = useState<SessionReport | null>(null);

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

  const previewQuery = useQuery({
    queryKey: ['session-preview', session?.id],
    queryFn: () =>
      apiFetch<ClosePreview>(`/sessions/${session!.id}/close-preview`, { method: 'POST' }),
    enabled: session !== null && session.status === 'open',
  });
  const preview = previewQuery.data;

  const open = useMutation({
    mutationFn: (payload: { opening_cash: number; opening_note: string | null }) =>
      apiFetch<{ session: SessionSummary }>('/sessions', {
        method: 'POST',
        body: { register_id: registerId, ...payload },
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['session-current', registerId], { session: result.session });
      void queryClient.invalidateQueries({ queryKey: ['session-current', registerId] });
      setOpeningNote('');
      setError(null);
      setReport(null);
    },
    onError: (mutationError) => setError(describeError(mutationError)),
  });

  const moveCash = useMutation({
    mutationFn: (payload: { kind: 'in' | 'out'; amount: number; reason: string }) =>
      apiFetch<{ movement: CashMovementSummary }>(`/sessions/${session!.id}/cash-movements`, {
        method: 'POST',
        body: payload,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['session-preview', session?.id] });
      setMovementAmount('');
      setMovementReason('');
      setError(null);
    },
    onError: (mutationError) => setError(describeError(mutationError)),
  });

  const close = useMutation({
    mutationFn: (payload: { counted_cash: number; closing_note: string | null }) =>
      apiFetch<CloseSessionResult>(`/sessions/${session!.id}/close`, {
        method: 'POST',
        body: payload,
      }),
    onSuccess: (result) => {
      setReport(result.report);
      setCountedCash('');
      setClosingNote('');
      queryClient.setQueryData(['session-current', registerId], { session: null });
      void queryClient.invalidateQueries({ queryKey: ['session-current', registerId] });
      setError(null);
    },
    onError: (mutationError) => {
      setError(describeError(mutationError));
      void queryClient.invalidateQueries({ queryKey: ['session-preview', session?.id] });
    },
  });

  function chooseRegister(id: string): void {
    setRegisterId(id);
    window.localStorage.setItem(REGISTER_KEY, id);
    setReport(null);
    setError(null);
  }

  function submitOpen(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (!online) {
      setError('Connect to the internet before opening a register session.');
      return;
    }
    const cash = wholeNumberOrNull(openingCash);
    if (cash === null) {
      setError('Opening cash must be a non-negative whole amount.');
      return;
    }
    open.mutate({ opening_cash: cash, opening_note: nullableText(openingNote) });
  }

  function submitMovement(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    const amount = wholeNumberOrNull(movementAmount);
    if (amount === null || amount === 0) {
      setError('Cash amount must be a positive whole amount.');
      return;
    }
    if (movementReason.trim().length === 0) {
      setError('A reason is required for cash in or out.');
      return;
    }
    moveCash.mutate({ kind: movementKind, amount, reason: movementReason.trim() });
  }

  function submitClose(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (unsentSales > 0) {
      setError('Sync all queued sales and resolve sync problems before closing the session.');
      return;
    }
    if (outboxUnknown) {
      setError('The local outbox could not be checked. Reopen the app before closing the session.');
      return;
    }
    if (!online) {
      setError('Connect to the internet before closing the register session.');
      return;
    }
    const counted = wholeNumberOrNull(countedCash);
    if (counted === null) {
      setError('Counted cash must be a non-negative whole amount.');
      return;
    }
    close.mutate({ counted_cash: counted, closing_note: nullableText(closingNote) });
  }

  const selectedRegister = registers.find((register) => register.id === registerId) ?? null;
  const countedNumber = wholeNumberOrNull(countedCash);
  const liveDifference =
    preview === undefined || countedNumber === null
      ? null
      : countedNumber - preview.cash.expected_cash;

  return (
    <div className="screen">
      <PageHeader
        title="Register and cash"
        description="Open a shift, record cash movements, and close with a stored reconciliation report."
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

      <PrinterPanel catalog={catalog} />

      <ErrorBanner message={error} />
      {previewQuery.isError ? <ErrorBanner message={describeError(previewQuery.error)} /> : null}

      {registersQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading registers...</p>
        </div>
      ) : registersQuery.isError ? (
        <ErrorBanner message={describeError(registersQuery.error)} />
      ) : activeRegisters.length === 0 ? (
        <EmptyState>No active registers. Ask an owner or manager to set one up.</EmptyState>
      ) : report !== null ? (
        <SessionReportPanel report={report} onDone={() => setReport(null)} />
      ) : sessionQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Checking the register session...</p>
        </div>
      ) : sessionQuery.isError ? (
        <ErrorBanner message={describeError(sessionQuery.error)} />
      ) : session === null ? (
        <div className="workspace">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>{selectedRegister?.name ?? 'Register'} is closed</h3>
                <span className="muted">Start a shift by counting the drawer float.</span>
              </div>
            </div>
            <EmptyState>
              Opening a session records who opened it, the time, and the opening cash. Only one
              session can be open on this register.
            </EmptyState>
          </section>

          <form className="panel form-panel" onSubmit={submitOpen}>
            <div className="panel-heading">
              <h3>Open session</h3>
            </div>
            <label className="field">
              <span>Opening cash (UGX)</span>
              <input
                inputMode="numeric"
                required
                value={openingCash}
                onChange={(event) => setOpeningCash(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Opening note</span>
              <textarea
                rows={3}
                value={openingNote}
                onChange={(event) => setOpeningNote(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="button button-primary"
              disabled={open.isPending || !online}
            >
              {open.isPending ? 'Opening...' : 'Open register'}
            </button>
            {online ? null : (
              <p className="muted">Connect to the internet to open a new session.</p>
            )}
          </form>
        </div>
      ) : (
        <div className="workspace">
          <div className="stack">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Session {session.number}</h3>
                  <span className="muted">
                    {session.register_name} · opened by {session.opened_by_name}
                  </span>
                </div>
                <span className="pill pill-active">{session.status}</span>
              </div>
              <div className="panel-body">
                <div className="metric-grid">
                  <Metric label="Opening cash" value={formatUgx(session.opening_cash)} />
                  <Metric
                    label="Cash payments"
                    value={preview === undefined ? '—' : formatUgx(preview.cash.cash_payments)}
                  />
                  <Metric
                    label="Cash in"
                    value={preview === undefined ? '—' : formatUgx(preview.cash.cash_in)}
                  />
                  <Metric
                    label="Cash out"
                    value={preview === undefined ? '—' : formatUgx(preview.cash.cash_out)}
                  />
                  <Metric
                    label="Expected cash"
                    value={preview === undefined ? '—' : formatUgx(preview.cash.expected_cash)}
                    strong
                  />
                </div>
                <p className="muted">Opened {formatTimestamp(session.opened_at)}</p>
              </div>
            </section>

            <section className="panel">
              <div className="panel-heading">
                <h3>Cash movements</h3>
                <span className="muted">{preview?.cash_movements.length ?? 0} this session</span>
              </div>
              {preview === undefined ? null : preview.cash_movements.length === 0 ? (
                <EmptyState>No cash in or out yet.</EmptyState>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Direction</th>
                        <th>Amount</th>
                        <th>Reason</th>
                        <th>By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.cash_movements.map((movement) => (
                        <tr key={movement.id}>
                          <td>{formatTimestamp(movement.created_at)}</td>
                          <td>
                            <span className={movement.kind === 'in' ? 'tag tag-positive' : 'tag'}>
                              {movement.kind === 'in' ? 'In' : 'Out'}
                            </span>
                          </td>
                          <td>{formatUgx(movement.amount)}</td>
                          <td>{movement.reason}</td>
                          <td>{movement.created_by_name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-heading">
                <h3>Open orders</h3>
                <span className="muted">{preview?.open_orders.length ?? 0} blocking close</span>
              </div>
              {preview === undefined ? null : preview.open_orders.length === 0 ? (
                <EmptyState>No open orders. The session can close.</EmptyState>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Opened</th>
                        <th>Tab</th>
                        <th>Table</th>
                        <th>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.open_orders.map((order) => (
                        <tr key={order.id}>
                          <td>{formatTimestamp(order.created_at)}</td>
                          <td>{order.tab_name ?? '—'}</td>
                          <td>{order.table_id ?? '—'}</td>
                          <td>{formatUgx(order.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <div className="side-column">
            <form className="panel form-panel" onSubmit={submitMovement}>
              <div className="panel-heading">
                <h3>Cash in / out</h3>
              </div>
              <label className="field">
                <span>Direction</span>
                <select
                  value={movementKind}
                  onChange={(event) => setMovementKind(event.target.value === 'out' ? 'out' : 'in')}
                >
                  <option value="in">Cash in</option>
                  <option value="out">Cash out</option>
                </select>
              </label>
              <label className="field">
                <span>Amount (UGX)</span>
                <input
                  inputMode="numeric"
                  required
                  value={movementAmount}
                  onChange={(event) => setMovementAmount(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Reason</span>
                <input
                  required
                  value={movementReason}
                  onChange={(event) => setMovementReason(event.target.value)}
                  placeholder="Buying ice, change from safe..."
                />
              </label>
              <button type="submit" className="button" disabled={moveCash.isPending}>
                {moveCash.isPending ? 'Recording...' : 'Record movement'}
              </button>
            </form>

            <form className="panel form-panel" onSubmit={submitClose}>
              <div className="panel-heading">
                <h3>Close session</h3>
              </div>
              <label className="field">
                <span>Counted cash (UGX)</span>
                <input
                  inputMode="numeric"
                  required
                  value={countedCash}
                  onChange={(event) => setCountedCash(event.target.value)}
                />
              </label>
              {liveDifference === null ? null : (
                <p className={liveDifference === 0 ? 'muted' : 'difference-warning'}>
                  Difference from expected: {formatUgx(liveDifference)}
                </p>
              )}
              <label className="field">
                <span>Closing note</span>
                <textarea
                  rows={3}
                  value={closingNote}
                  onChange={(event) => setClosingNote(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="button button-primary"
                disabled={
                  close.isPending ||
                  preview === undefined ||
                  !preview.can_close ||
                  !online ||
                  outboxUnknown ||
                  unsentSales > 0
                }
              >
                {close.isPending ? 'Closing...' : 'Close register'}
              </button>
              {unsentSales > 0 ? (
                <p className="difference-warning">
                  {unsentSales} queued sale(s) must sync before this session can close.
                </p>
              ) : null}
              {outboxUnknown ? (
                <p className="difference-warning">
                  The local outbox could not be checked. Do not close this session yet.
                </p>
              ) : null}
              {online ? null : (
                <p className="muted">Connect to the internet before closing this session.</p>
              )}
              {preview !== undefined && preview.open_orders.length > 0 ? (
                <p className="difference-warning">
                  Close or cancel the open orders before closing this session.
                </p>
              ) : null}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}): ReactNode {
  return (
    <div className={strong ? 'metric metric-strong' : 'metric'}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function SessionReportPanel({
  report,
  onDone,
}: {
  report: SessionReport;
  onDone: () => void;
}): ReactNode {
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h3>Closing report {report.session.number}</h3>
            <span className="muted">
              {report.session.register_name} · closed by {report.session.closed_by_name ?? '—'} ·{' '}
              {formatTimestamp(report.session.closed_at)}
            </span>
          </div>
          <button type="button" className="button button-small" onClick={onDone}>
            Start next session
          </button>
        </div>
        <div className="panel-body">
          <div className="metric-grid">
            <Metric label="Gross sales" value={formatUgx(report.orders.gross_sales)} />
            <Metric label="Refunds" value={formatUgx(report.orders.refunds)} />
            <Metric label="Net sales" value={formatUgx(report.orders.net_sales)} />
            <Metric label="Tax total" value={formatUgx(report.orders.tax_total)} />
            <Metric label="Expected cash" value={formatUgx(report.cash.expected_cash)} />
            <Metric label="Counted cash" value={formatUgx(report.cash.counted_cash)} />
            <Metric
              label="Difference"
              value={formatUgx(report.cash.cash_difference)}
              strong={report.cash.flagged}
            />
          </div>
          <p className={report.cash.flagged ? 'difference-warning' : 'muted'}>
            {report.cash.flagged
              ? `Cash difference is at or above the ${formatUgx(report.cash.alert_threshold)} alert threshold.`
              : 'Cash difference is within the alert threshold.'}
          </p>
        </div>
      </section>

      <div className="workspace">
        <section className="panel">
          <div className="panel-heading">
            <h3>Payments by method</h3>
            <span className="muted">
              {report.orders.paid_count} paid · {report.orders.cancelled_count} cancelled ·{' '}
              {report.orders.refund_count} refunds
            </span>
          </div>
          {report.payments.length === 0 ? (
            <EmptyState>No confirmed payments in this session.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Count</th>
                    <th>Total</th>
                    <th>References</th>
                  </tr>
                </thead>
                <tbody>
                  {report.payments.map((payment) => (
                    <tr key={payment.payment_method_id}>
                      <td>{payment.name}</td>
                      <td>{payment.count}</td>
                      <td>{formatUgx(payment.total)}</td>
                      <td>
                        {payment.references.length === 0
                          ? '—'
                          : payment.references
                              .map(
                                (reference) =>
                                  `${reference.reference} (${reference.receipt_no ?? 'order'})`,
                              )
                              .join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h3>Voided lines</h3>
            <span className="muted">{report.voided_lines.length} total</span>
          </div>
          {report.voided_lines.length === 0 ? (
            <EmptyState>No voided lines in this session.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Reason</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {report.voided_lines.map((line) => (
                    <tr key={line.line_id}>
                      <td>{line.receipt_no ?? line.order_id.slice(0, 8)}</td>
                      <td>{line.name}</td>
                      <td>{line.qty}</td>
                      <td>{line.reason}</td>
                      <td>{line.voided_by_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
