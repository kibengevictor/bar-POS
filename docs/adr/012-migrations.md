# ADR-012: Checksummed SQL migrations with an advisory lock

- Status: accepted
- Date: 2026-12-08
- Requirement: section 12.2, section 28.7

## Context

Migrations are reviewed SQL files. They must apply exactly once, in order, on a fresh database and
on production, while a mistake in already-applied history must be visible.

## Decision

Use `db/migrations/NNN_description.sql` files and a small TypeScript runner. The runner:

1. takes a PostgreSQL advisory lock so two deploy processes cannot race;
2. records every file's SHA-256 checksum in `schema_migrations`;
3. runs each pending file in its own transaction;
4. refuses to continue if an applied file changed or disappeared.

`pnpm db:check` and `GET /ready` use the same comparison. A schema change is a new file, never an
edit to an applied one.

## Consequences

History is reviewable and tamper-evident. Deployments can safely run migrations on start. The
`001_init.sql` header says PostgreSQL 14+, while the supported and tested version is 16; the
compose service and CI use `postgres:16`.
