# ADR-006: No hard deletes on financial and stock data

- Status: accepted
- Date: 2026-12-08
- Requirement: BR-07, BR-13, BR-17, NFR-DATA-01

## Context

Deleting a sale or a stock movement destroys the audit trail and makes reconciliation impossible.

## Decision

Financial and stock rows are never hard-deleted. Users, products, categories and payment methods
are deactivated with an `active` flag. `audit_log` and `stock_movements` are append-only and are
protected by database triggers that reject `UPDATE` and `DELETE`. A restricted database role without
delete rights will be added before production.

## Consequences

Mistakes are corrected with refund orders, reversal/void records or compensating stock movements.
History and reports always include deactivated records. Purge jobs are not allowed on these tables.
