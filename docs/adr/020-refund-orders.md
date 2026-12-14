# 020 - Refund orders

- Status: Accepted
- Date: 2026-12-14

## Context

Paid orders are final financial records. A customer may still return a drink, a payment may have been
mistaken, and stock may or may not be resellable. The correction has to consume a receipt, appear in
the session where the money leaves the drawer, and be safe to retry after a dropped response. Editing
the original paid lines would break the audit trail and the totals already reported by earlier
sessions and receipts.

## Decision

- A refund is a new order, requested as `POST /orders/:id/refund` with a client-generated refund
  UUID, the refunding session, payment method, optional reference, reason and per-line quantities.
- The server locks the original order and lines, rejects unpaid orders and existing refund orders,
  and checks each quantity against the unrefunded quantity on that line. Over-refunds return
  `REFUND_EXCEEDS_SOLD`.
- The refund order is paid immediately, belongs to the refunding session and register, gets its own
  receipt number, stores `refund_of_order_id`, and has negative total, tax, discount and paid
  amounts. Its lines are negative and link back with `refunded_line_id`; one negative payment is
  written when the refund amount is non-zero.
- Restocking is per line and defaults to true. Returned quantities create append-only
  `refund_return` stock movements in the same transaction. A non-restockable return leaves stock
  unchanged.
- Repeating the same refund UUID returns the stored refund. The original sale is never modified.
  The refund action is audited, requires `refund:create`, and is available to managers and owners.
- Session reports already include refund orders and negative payments, so refunds reduce expected
  cash in the session that records them.

## Consequences

- Original receipts, line snapshots and stock movements remain immutable.
- Reports can show gross sales, refunds and net amounts without reconstructing edited history.
- A refund must happen in an open session on a register the user can use, even when the original
  sale came from another register.
- Refund lines cannot themselves be refunded; further correction requires a new sale or a future
  supervisor adjustment flow.
