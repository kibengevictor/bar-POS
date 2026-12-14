import {
  formatUgx,
  type AuditReport,
  type OpenTabsReport,
  type SalesReport,
  type StockReport,
  type VoidRefundReport,
} from '@barpos/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { apiFetch, describeError, readToken } from '../api';
import { EmptyState, ErrorBanner, PageHeader } from '../ui';

type ReportKind = 'sales' | 'open-tabs' | 'stock' | 'voids-refunds' | 'audit';

type ReportData =
  | { kind: 'sales'; data: SalesReport }
  | { kind: 'open-tabs'; data: OpenTabsReport }
  | { kind: 'stock'; data: StockReport }
  | { kind: 'voids-refunds'; data: VoidRefundReport }
  | { kind: 'audit'; data: AuditReport };

const REPORT_TABS: ReadonlyArray<{ id: ReportKind; label: string }> = [
  { id: 'sales', label: 'Sales' },
  { id: 'open-tabs', label: 'Open tabs' },
  { id: 'stock', label: 'Stock' },
  { id: 'voids-refunds', label: 'Voids and refunds' },
  { id: 'audit', label: 'Audit log' },
];

function isoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function defaultRange(): { from: string; to: string } {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 6);
  return { from: isoDate(from), to: isoDate(to) };
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}

function ReportTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }): ReactNode {
  if (rows.length === 0) {
    return <EmptyState>No rows for this period.</EmptyState>;
  }
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className="stat-card">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function ReportsScreen(): ReactNode {
  const initial = defaultRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [kind, setKind] = useState<ReportKind>('sales');
  const [auditAction, setAuditAction] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const params = new URLSearchParams();
  if (kind !== 'open-tabs') {
    params.set('from', from);
    params.set('to', to);
  }
  if (kind === 'audit' && auditAction.trim().length > 0) {
    params.set('action', auditAction.trim());
  }
  const queryString = params.toString();

  const reportQuery = useQuery<ReportData>({
    queryKey: ['report', kind, from, to, auditAction],
    queryFn: async () => {
      if (kind === 'sales') {
        return {
          kind,
          data: await apiFetch<SalesReport>(`/reports/sales?${queryString}`),
        };
      }
      if (kind === 'open-tabs') {
        return {
          kind,
          data: await apiFetch<OpenTabsReport>('/reports/open-tabs'),
        };
      }
      if (kind === 'stock') {
        return {
          kind,
          data: await apiFetch<StockReport>(`/reports/stock?${queryString}`),
        };
      }
      if (kind === 'voids-refunds') {
        return {
          kind,
          data: await apiFetch<VoidRefundReport>(`/reports/voids-refunds?${queryString}`),
        };
      }
      return {
        kind,
        data: await apiFetch<AuditReport>(`/reports/audit?${queryString}`),
      };
    },
  });

  async function exportCsv(): Promise<void> {
    setExportError(null);
    setExporting(true);
    try {
      const csvParams = new URLSearchParams(params);
      csvParams.set('format', 'csv');
      const token = readToken();
      const response = await fetch(`/api/v1/reports/${kind}?${csvParams.toString()}`, {
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        throw new Error(`The CSV export failed with status ${response.status}.`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = kind === 'open-tabs' ? 'open-tabs.csv' : `${kind}-${from}-to-${to}.csv`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(describeError(error));
    } finally {
      setExporting(false);
    }
  }

  const result = reportQuery.data;

  return (
    <div className="screen">
      <PageHeader
        title="Reports"
        description="Sales, open tabs, stock, voids, refunds and audit events for the business."
        actions={
          <>
            <button
              type="button"
              className="button"
              onClick={() => void reportQuery.refetch()}
              disabled={reportQuery.isFetching}
            >
              Refresh
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => void exportCsv()}
              disabled={exporting}
            >
              {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
          </>
        }
      />

      <ErrorBanner message={exportError} />
      <section className="panel report-controls">
        <div className="panel-body">
          <div className="category-strip">
            {REPORT_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={kind === tab.id ? 'chip chip-active' : 'chip'}
                onClick={() => setKind(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {kind === 'open-tabs' ? (
            <p className="muted">Open tabs are live and do not use a date range.</p>
          ) : (
            <div className="field-grid report-range">
              <label className="field">
                <span>From</span>
                <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
              </label>
              <label className="field">
                <span>To</span>
                <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
              </label>
              {kind === 'audit' ? (
                <label className="field">
                  <span>Action</span>
                  <input
                    value={auditAction}
                    onChange={(event) => setAuditAction(event.target.value)}
                    placeholder="e.g. order.line_voided"
                  />
                </label>
              ) : null}
            </div>
          )}
        </div>
      </section>

      {reportQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading report...</p>
        </div>
      ) : reportQuery.isError || result === undefined ? (
        <ErrorBanner message={describeError(reportQuery.error)} />
      ) : result.kind === 'sales' ? (
        <>
          <div className="stat-grid">
            <Stat label="Net sales" value={formatUgx(result.data.totals.net_sales)} />
            <Stat label="Gross sales" value={formatUgx(result.data.totals.gross_sales)} />
            <Stat label="Refunds" value={formatUgx(result.data.totals.refunds)} />
            <Stat label="Discounts" value={formatUgx(result.data.totals.discounts)} />
            <Stat label="Paid orders" value={String(result.data.totals.paid_orders)} />
            <Stat label="Items sold" value={String(result.data.totals.items_sold)} />
          </div>
          <div className="report-grid">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Daily sales</h3>
                  <span className="muted">Net of refunds</span>
                </div>
              </div>
              <ReportTable
                headers={['Date', 'Orders', 'Gross', 'Refunds', 'Net', 'Discounts', 'Items']}
                rows={result.data.by_day.map((row) => [
                  row.date,
                  row.paid_orders,
                  formatUgx(row.gross_sales),
                  formatUgx(row.refunds),
                  formatUgx(row.net_sales),
                  formatUgx(row.discounts),
                  row.items_sold,
                ])}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Products</h3>
                  <span className="muted">Top 100 by revenue</span>
                </div>
              </div>
              <ReportTable
                headers={['Product', 'Category', 'Qty', 'Revenue']}
                rows={result.data.by_product.map((row) => [
                  row.product_name,
                  row.category_name ?? '—',
                  row.qty_sold,
                  formatUgx(row.revenue),
                ])}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Categories</h3>
                </div>
              </div>
              <ReportTable
                headers={['Category', 'Qty', 'Revenue']}
                rows={result.data.by_category.map((row) => [
                  row.category_name,
                  row.qty_sold,
                  formatUgx(row.revenue),
                ])}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Staff</h3>
                </div>
              </div>
              <ReportTable
                headers={['Staff', 'Orders', 'Gross', 'Refunds', 'Voids']}
                rows={result.data.by_staff.map((row) => [
                  row.staff_name,
                  row.paid_orders,
                  formatUgx(row.gross_sales),
                  formatUgx(row.refunds),
                  `${row.void_lines} · ${formatUgx(row.void_amount)}`,
                ])}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>By hour</h3>
                </div>
              </div>
              <ReportTable
                headers={['Hour', 'Orders', 'Revenue']}
                rows={result.data.by_hour.map((row) => [
                  `${String(row.hour).padStart(2, '0')}:00`,
                  row.paid_orders,
                  formatUgx(row.revenue),
                ])}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Payment methods</h3>
                </div>
              </div>
              <ReportTable
                headers={['Method', 'Kind', 'Payments', 'Amount']}
                rows={result.data.by_payment_method.map((row) => [
                  row.payment_method_name,
                  row.kind,
                  row.payment_count,
                  formatUgx(row.amount),
                ])}
              />
            </section>
          </div>
        </>
      ) : result.kind === 'open-tabs' ? (
        <>
          <div className="stat-grid">
            <Stat label="Open tabs" value={String(result.data.totals.orders)} />
            <Stat label="Total" value={formatUgx(result.data.totals.total)} />
            <Stat label="Paid" value={formatUgx(result.data.totals.paid_total)} />
            <Stat label="Due" value={formatUgx(result.data.totals.due)} />
          </div>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Open tabs</h3>
                <span className="muted">Sorted by opening time</span>
              </div>
            </div>
            <ReportTable
              headers={[
                'Tab',
                'Table',
                'Session',
                'Register',
                'Opened',
                'Age',
                'Total',
                'Due',
                'Cashier',
              ]}
              rows={result.data.rows.map((row) => [
                row.tab_name ?? 'Walk-in',
                row.table_name ?? '—',
                row.session_number,
                row.register_name,
                formatTime(row.opened_at),
                `${row.age_minutes} min`,
                formatUgx(row.total),
                formatUgx(row.due),
                row.created_by_name,
              ])}
            />
          </section>
        </>
      ) : result.kind === 'stock' ? (
        <div className="report-grid">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Stock levels</h3>
                <span className="muted">Active stock items</span>
              </div>
            </div>
            <ReportTable
              headers={['Item', 'Unit', 'On hand', 'Reorder', 'Status']}
              rows={result.data.levels.map((row) => [
                row.name,
                row.base_unit,
                row.on_hand,
                row.reorder_level ?? '—',
                row.negative ? 'Negative' : row.below_reorder ? 'Below reorder' : 'OK',
              ])}
            />
          </section>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Stock variance</h3>
                <span className="muted">Wastage and adjustments in the period</span>
              </div>
            </div>
            <ReportTable
              headers={['Item', 'Unit', 'Wastage', 'Adjustment']}
              rows={result.data.variance.map((row) => [
                row.name,
                row.base_unit,
                row.wastage_qty,
                row.adjustment_qty,
              ])}
            />
          </section>
        </div>
      ) : result.kind === 'voids-refunds' ? (
        <>
          <div className="stat-grid">
            <Stat
              label="Voids"
              value={`${result.data.totals.voids} · ${formatUgx(result.data.totals.void_amount)}`}
            />
            <Stat
              label="Refunds"
              value={`${result.data.totals.refunds} · ${formatUgx(result.data.totals.refund_amount)}`}
            />
            <Stat
              label="Discounts"
              value={`${result.data.totals.discounts} · ${formatUgx(result.data.totals.discount_amount)}`}
            />
          </div>
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Voids, refunds and discounts</h3>
              </div>
            </div>
            <ReportTable
              headers={['Type', 'When', 'Receipt', 'Product', 'Qty', 'Amount', 'Reason', 'Staff']}
              rows={result.data.rows.map((row) => [
                row.kind,
                formatTime(row.occurred_at),
                row.receipt_no ?? '—',
                row.product_name ?? '—',
                row.qty ?? '—',
                formatUgx(row.amount),
                row.reason ?? '—',
                row.actor_name,
              ])}
            />
          </section>
        </>
      ) : (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h3>Audit log</h3>
              <span className="muted">Most recent 1,000 matching events</span>
            </div>
          </div>
          <ReportTable
            headers={['When', 'Actor', 'Action', 'Entity', 'Reason']}
            rows={result.data.rows.map((row) => [
              formatTime(row.created_at),
              row.actor_name ?? 'System',
              row.action,
              `${row.entity_type}${row.entity_id === null ? '' : ` · ${row.entity_id}`}`,
              row.reason ?? '—',
            ])}
          />
        </section>
      )}
    </div>
  );
}
