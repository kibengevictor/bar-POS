# ADR-010: Database access layer: Kysely

- Status: accepted
- Date: 2026-12-08
- Requirement: section 12.2, NFR-MNT-01
- Supersedes: the open question "Drizzle or Kysely"

## Context

The design values visible SQL, explicit transactions and typed queries without hiding PostgreSQL
behaviour behind an ORM.

## Decision

Use Kysely with a typed `Database` interface and the `pg` driver. Service functions receive a
transaction handle. Schema types are maintained in the API data layer and expanded in M1.

## Consequences

Queries are parameterised and readable, and transaction boundaries stay explicit. Schema type drift
is a risk; migration tests and review catch it. No lazy loading or implicit queries exist.
