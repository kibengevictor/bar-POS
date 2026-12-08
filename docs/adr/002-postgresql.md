# ADR-002: PostgreSQL as the only database

- Status: accepted
- Date: 2026-12-08
- Requirement: NFR-DATA-01, BR-05

## Context

The system needs transactions, constraints, partial unique indexes, JSONB for audit snapshots and
reliable concurrent writes on a small server.

## Decision

PostgreSQL 16 is the only database. Money totals, stock movements, receipt numbers and audit rows
are written in a single transaction where required.

## Consequences

The schema can enforce invariants close to the data. A PostgreSQL instance is required in
development, tests, CI and production. Migrations are plain reviewed SQL.
