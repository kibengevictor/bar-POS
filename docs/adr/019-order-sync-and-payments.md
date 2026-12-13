# 019 - Order sync and payment settlement

- Status: Accepted
- Date: 2026-12-11

## Context

The till builds an order locally, may keep it open as a tab or table, and can lose connectivity before
the server confirms it. Payments can be split across cash and manual mobile money, cash tenders can
exceed the amount due, and a paid order must remain an immutable financial record. The server, not
the client, must own prices, totals, receipts, stock movements and the final paid state.

## Decision

- `POST /orders/sync` upserts a complete order by its client-generated UUID. Repeating a sync for a
  paid or cancelled order returns the stored order without applying further changes.
- Existing open orders accept an optional `version`; a stale version returns `VERSION_CONFLICT`.
- The server snapshots product name, unit price and tax rate when a line is first added and recomputes
  line totals, discounts, tax and order totals on every sync.
- Each line discount is capped by the signed-in user's `max_discount_bp`. Removed lines are voided
  with an audit reason instead of deleted. Once any confirmed payment exists, line changes are
  rejected with `ORDER_LOCKED`.
- Payment rows use client UUIDs and are idempotent when the id and data match. References are
  required when the payment method asks for one; the database unique index prevents reusing a
  confirmed reference.
- Cash tendered above the total creates a negative confirmed cash payment for change. An order is
  paid when confirmed payments cover the total; the positive change amount is stored separately.
- The receipt counter runs inside the payment transaction, so a paid order gets one `R-000001`
  style number. Paid and cancelled orders are final.
- Stock is deducted once, in the same transaction as the transition to paid, from every recipe item
  on each non-voided line. Stock movements are append-only.
- Cancelling an unpaid order requires a reason. An order with confirmed payments cannot be
  cancelled; it is completed instead, leaving any correction to a later refund flow.

## Consequences

- A retried sync cannot double-charge, double-deduct stock or consume another receipt number.
- Offline clients can generate stable ids and reconcile an ambiguous response with
  `GET /orders/:id` or `GET /orders/open`.
- The sell screen can save tabs and tables, collect split payments and show the server-calculated
  change without duplicating money rules in the browser.
- Refunds, automatic mobile-money callbacks, printing and the offline queue build on this contract
  without rewriting paid orders.
