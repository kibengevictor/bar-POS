# ADR-017: CSV product import semantics

- Status: accepted
- Date: 2026-12-09
- Requirement: FR-CAT-07

## Context

Managers often receive a menu as a spreadsheet. Importing must be fast to prepare, safe with money,
and forgiving when a few rows are wrong. Creating categories implicitly would turn spelling mistakes
into hidden menu structure.

## Decision

- Accept `text/csv` or JSON `{ "csv": "..." }`. Require `name`, `category` and `price` headers;
  accept optional tax, barcode, family, stock, colour, image, sort and active columns.
- Match categories by case-insensitive exact name. Reject missing and ambiguous category names.
  Do not create categories during import.
- Parse prices and other integers from digit-only strings and reject fractions. Never use floating
  point or `parseFloat` for money.
- Import rows independently. A bad row is reported with its source row number, code, message and
  optional field, while successful rows are committed and audited individually.
- Limit one import to 5000 rows. Allow managers and owners with `catalog:import`; cashiers cannot
  import.

## Consequences

Imports are partially successful by design, so the response is the source of truth for what needs
fixing. Re-running the same file can create duplicate product names; barcodes still enforce their
unique constraint and are reported as errors. The local parser avoids a runtime dependency and
handles quoted fields, escaped quotes, CRLF and embedded newlines. Per-row transactions are simple
and auditable; a future very large import can batch rows if volume requires it.
