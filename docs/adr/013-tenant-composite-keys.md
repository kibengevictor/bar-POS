# ADR-013: Tenant isolation with composite foreign keys

- Status: accepted
- Date: 2026-12-08
- Requirement: BR-15, NFR-SEC-02

## Context

Every tenant table is supposed to carry `business_id`, but `001_init.sql` omitted it from
`order_lines` and `recipe_items`. Simple single-column foreign keys also allowed a row in one
business to point at a product, order or user belonging to another business.

Application-level filtering is still required for reads, but the database should reject
cross-tenant relationships rather than rely only on correct route code.

## Decision

`002_schema_hardening.sql` backfills `business_id` on `order_lines` and `recipe_items`, makes it
`NOT NULL`, and adds composite foreign keys of the form:

```sql
FOREIGN KEY (business_id, parent_id) REFERENCES parent (business_id, id)
```

Tenant relationships use these keys, including order lines, payments, sessions, orders, recipes,
stock movements, audit entries and register payment methods. Existing single-column foreign keys
stay in place as a second safety net.

## Consequences

Cross-business references fail at the database boundary, and future tenant tables must follow the
same pattern. The schema carries more unique indexes and foreign keys, and queries still need an
explicit `business_id` filter for reads. Schema changes after this point must not bypass the
composite-key rule.
