# ADR-024: Stock items, recipes and append-only movements

- Status: accepted
- Date: 2026-12-14
- Requirement: FR-STK-01 to FR-STK-06, FR-REP-05

## Context

The schema already has stock items with a cached on-hand balance, per-product recipe quantities and
append-only stock movements. M5 deducts recipe stock inside the order-payment transaction, and M6
can return stock on a refund. Managers still need to create stock items, set recipes, receive or
write off stock, run a stock take and see movement history without editing the balance directly.

## Decision

- Reuse `stock_items`, `recipe_items` and `stock_movements`; M9 needs no schema migration.
- Keep `stock_items.on_hand` as a transactionally maintained cache. Every stock write locks the stock
  item row, inserts a movement, updates the balance and writes an audit event in one transaction.
  Movement rows are never updated or deleted.
- Creating a stock item may include an opening quantity. A positive opening quantity creates an
  `opening` movement; zero opening stock creates no movement.
- Record receipts as positive `receipt` movements, signed corrections as `adjustment`, and wastage as
  a negative `wastage` movement. All three require a reason. Adjustment, receipt and wastage input
  quantities remain strings, are validated to three decimal places, and are converted to exact
  thousandths with `BigInt` in the service.
- Model a stock take as a counted quantity. The service calculates `counted - on_hand` and records
  that difference as an `adjustment` movement with the counted quantity in the reason. A zero
  difference writes an audit event but no movement because movement quantities cannot be zero.
- Accept an optional client UUID for a movement. Retrying the same movement returns the existing row
  and does not change stock again; reusing that UUID for different movement data is rejected.
- Restrict stock routes and recipe editing to manager/owner `stock:manage`. Low-stock state is
  `reorder_level > 0 and on_hand <= reorder_level`; negative stock is also flagged. The Reports screen
  continues to expose stock levels and wastage/adjustment variance under `reports:view`.
- Replace a product recipe atomically: validate that the product exists, is stock-tracked and every
  stock item is active, then replace all `recipe_items` for that product. Removing a recipe is an
  empty item list. Recipe changes are audited.
- Keep M5 sale deduction and M6 refund restocking as the only automatic stock movement paths. The new
  API does not allow direct edits of `on_hand` or recipe-driven sale movements.
- Add a manager/owner **Stock and recipes** screen for stock creation, edits, movements, history,
  low-stock indicators and per-product recipe editing.

## Consequences

Stock balances remain fast to read and every change is attributable. Stock takes do not need a new
movement kind, but reports see them as adjustments and must use the reason text to distinguish a
count correction from a manual adjustment. Recipe rows are configuration and may be replaced; stock
movements remain permanent. Receipts currently record quantity and reason only, not supplier costs.
