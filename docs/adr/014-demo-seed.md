# ADR-014: Guarded, idempotent demo seed

- Status: accepted
- Date: 2026-12-08
- Requirement: section 28.11

## Context

Local development and demos need a realistic business, users, catalogue, tables, stock and
recipes. Seeding must not accidentally run against production, and re-running it must not create
duplicates.

## Decision

Keep demo data in `db/seed/NNN_description.sql`. The seed runner:

1. refuses to run when `NODE_ENV=production` unless `ALLOW_DEMO_SEED=1` is set explicitly;
2. runs all seed files in one transaction under a PostgreSQL advisory lock;
3. uses fixed UUIDs and `ON CONFLICT DO NOTHING` so repeated runs are no-ops;
4. is separate from migrations, so demo data never becomes part of schema history.

`pnpm db:seed` runs it, and `SEED_DEMO=1 pnpm dev` runs it after migrations. The demo users and
credentials are documented in the README and must be replaced before any real use.

## Consequences

Developers get deterministic data and can reseed safely. The seed is deliberately not a migration
and must not be used to create real operational data. A production deployment runs migrations only.
