# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses semantic versions.

## [Unreleased]

## [0.1.0] - 2026-12-08

### Added

- pnpm workspace with strict TypeScript, ESLint and Prettier.
- `@barpos/shared` money helpers using integer UGX and `BigInt` intermediates, with unit and
  property tests for rounding, inclusive tax, discounts, change and refund symmetry.
- Stable shared error codes and HTTP status mapping.
- `@barpos/db` migration runner with SHA-256 checksums, an advisory lock, one transaction per
  migration, `db:migrate` / `db:check` commands, and real-PostgreSQL tests.
- Fastify API foundation with Pino JSON logging, request ids, the shared error envelope,
  CORS, `GET /health` and `GET /ready`.
- PostgreSQL 16 Docker Compose service and a one-command `pnpm dev` workflow.
- GitHub Actions CI running formatting, lint, typecheck, build, migrations and tests against
  PostgreSQL 16.
- Architecture decision records ADR-001 to ADR-012 and this changelog.
