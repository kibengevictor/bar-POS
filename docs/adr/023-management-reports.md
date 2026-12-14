# ADR-023: Manager reports from operational tables with CSV export

- Status: accepted
- Date: 2026-12-14
- Requirement: FR-REPORT-01 to FR-REPORT-09

## Context

Managers need to review sales, open tabs, stock, exceptions and audit history without a separate
reporting database. The operational schema already stores paid and refund orders, line snapshots,
payments, stock movements, stock balances, void metadata and audit events. Reports must stay
tenant-isolated and must not block selling.

## Decision

- Calculate reports directly from the operational tables with Kysely/SQL. Use existing business and
  date indexes; no M8 migration or denormalised reporting table is required at pilot scale.
- Treat the date range as inclusive `from`/`to` dates in the business timezone. Convert the range to
  timezone-aware start and exclusive next-day boundaries in SQL before filtering timestamps.
- Sales are paid orders (`status = paid`) by `paid_at`. Positive orders are gross sales; refund orders
  (`refund_of_order_id` not null) are subtracted. Discounts and tax include refund rows, while item
  counts use non-refund, non-voided positive lines.
- Product, category, staff, hour and payment-method groupings use immutable line snapshots and
  confirmed, non-change payments. Staff refunds are attributed to the user who paid the refund;
  voids are attributed to `voided_by` so the approving manager is visible.
- Open tabs are a live query over open orders showing table/tab, session, register, age, total, paid
  amount and amount due. They ignore the date range.
- Stock reports show current active balances and wastage/adjustment movements in the range. Voids and
  refunds reports combine soft-voided lines, refund orders and discounted lines with reasons and
  actors. Audit report reads `audit_log`, optional action/entity filters and a 1,000-row cap.
- Expose `GET /reports/sales`, `/open-tabs`, `/stock`, `/voids-refunds` and `/audit`. The first four
  require `reports:view`; audit requires `audit:view`. Add `format=csv` to every route and stream a
  correctly quoted CSV attachment while JSON remains the default.
- The back-office **Reports** screen is manager/owner only and downloads CSV using the current bearer
  token rather than putting credentials in a URL.

## Consequences

Reports always reflect committed transactions and avoid sync lag. Complex aggregates run on the
primary database; at larger volumes they may need read replicas, materialised summaries or longer
date-range limits. CSV exports are intentionally report-specific rather than one generic dump. Audit
before/after JSON is preserved in JSON responses and serialised into CSV cells.
