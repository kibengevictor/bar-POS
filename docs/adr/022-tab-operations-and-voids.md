# ADR-022: Transactional tab operations and approved line voids

- Status: accepted
- Date: 2026-12-14
- Requirement: FR-ORDER-01 to FR-ORDER-08, FR-STAFF-03

## Context

Open tabs need to follow customers between tables and be combined or divided without corrupting
payments, receipts or stock. During service a sent line can also be wrong or spilled. Cashiers may
discover the problem, but the business wants a manager to approve writing value off. Paid orders are
already immutable financial records, so line changes must stop before the first confirmed payment.

## Decision

- Add manager/owner routes `POST /orders/:id/move`, `/merge` and `/split`, guarded by
  `orders:move`. All operations run in one transaction with row locks and tenant predicates.
- Move changes `table_id`/`tab_name` and increments the order version. It accepts an optional version
  for optimistic concurrency and validates that a target table is active.
- Merge moves the source lines to the target, recalculates the target, zeroes and cancels the source
  with a permanent `Merged into ...` reason, and writes an `order.merged` audit event. Both orders
  must be open, unpaid and in the same session.
- Split takes an id for the new order plus line quantities. It reduces or soft-voids source lines,
  inserts copied line snapshots in a new open order, recalculates both sides and returns both orders.
  The new order id makes retries idempotent. At least one item must remain on the source.
- Void a line through `POST /orders/:id/lines/:lineId/void`. The line must belong to an open, unpaid
  order. The request always requires a reason. A manager/owner with `orders:void:approve` can act
  directly; a cashier must include a manager username and PIN.
- PIN approval reuses the persisted lockout counter and Argon2id verification, requires the approving
  user to be active and hold `orders:void:approve`, and never creates a session. The approving user is
  stored in `voided_by`; the requesting cashier and approval are audited.
- Recalculate order totals and increments the order version after every change. No line or order row
  is hard-deleted.

## Consequences

Tab operations remain safe under concurrent tills and failed requests. Merged source orders remain
visible as cancelled history, and full-line splits appear as soft-voided source lines. Reports can
therefore distinguish operational split voids by reason text but still count them as voids. Paid
orders can only be corrected through the refund flow. Manager PIN approval adds one Argon2id check to
cashier voids and is subject to the same lockout as PIN login.
