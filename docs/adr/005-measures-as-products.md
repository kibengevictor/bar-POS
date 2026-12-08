# ADR-005: Measures as separate products with recipes

- Status: accepted
- Date: 2026-12-08
- Requirement: FR-CAT-04, FR-STK-02

## Context

A bar sells the same bottle as a single, a double and a whole bottle. A variants engine is more
complex than the first release needs.

## Decision

Each sellable measure is its own product (for example Gin Single, Gin Double, Gin Bottle). Products
that share a drink carry the same optional `family` label for display. Each product has a recipe
whose quantities point at the same stock item (50 ml, 100 ml, 750 ml).

## Consequences

Pricing is simple and stock stays correct per measure. Adding a new measure is a product and recipe
row, not a code change. Reports group by `family` when the owner wants one drink's total.
