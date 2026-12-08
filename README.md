# Bar POS

A fast, resilient point-of-sale system for bars, built for Uganda shillings (UGX), cash and
mobile money, offline-first selling, and auditable money and stock.

**Current status: M0 — foundations.** The API skeleton, migration runner, database container,
shared money package, linting, tests and CI are in place. The register, catalogue and back office
arrive in later milestones (see the project documentation).

## Requirements

- Node.js 24 LTS (`nvm use` reads `.nvmrc`)
- pnpm 12 (`corepack enable`)
- Docker Engine with the Compose v2 plugin (for the development database)

## Quick start

```bash
corepack enable
cp .env.example .env
# replace SESSION_SECRET in .env with a long random value
pnpm install
pnpm dev
```

`pnpm dev` starts PostgreSQL, waits for it, builds the shared packages, applies migrations and
starts the API with hot reload.

| URL                            | Purpose                                |
| ------------------------------ | -------------------------------------- |
| `http://localhost:3000/health` | Process is up                          |
| `http://localhost:3000/ready`  | Database reachable, migrations current |

If PostgreSQL is already running somewhere else:

```bash
SKIP_DOCKER=1 DATABASE_URL=postgresql://barpos:barpos_dev@localhost:5432/barpos pnpm dev
```

## Scripts

| Command             | What it does                                                      |
| ------------------- | ----------------------------------------------------------------- |
| `pnpm dev`          | Start database, migrate, run the API in watch mode                |
| `pnpm build`        | Build every workspace package                                     |
| `pnpm start`        | Run the compiled API                                              |
| `pnpm lint`         | ESLint (flat config, no `any`, no float money APIs)               |
| `pnpm typecheck`    | TypeScript strict mode across the workspace                       |
| `pnpm format`       | Prettier write                                                    |
| `pnpm format:check` | Prettier check                                                    |
| `pnpm test`         | Unit, property and real-PostgreSQL tests                          |
| `pnpm db:migrate`   | Apply pending migrations                                          |
| `pnpm db:check`     | Verify applied migrations and checksums; exits 1 when not current |

`DATABASE_URL` is required for `pnpm db:migrate`, `pnpm db:check`, the database tests and `/ready`.
The database tests create and drop throwaway databases, so they need a role with `CREATEDB`
(the Compose development user has it).

## Repository layout

```text
apps/
  api/                 Fastify server
    src/routes/        parse, validate, check role, call a service
    src/plugins/       request id, error handler, shared plugins
    src/db/            Kysely and PostgreSQL connection
    test/              API tests against real PostgreSQL
packages/
  shared/              money helpers, error codes, Zod schemas (later)
db/
  migrations/          versioned, checksummed SQL
  src/                 migration runner
  test/                migration and constraint tests
docs/
  adr/                 architecture decision records
scripts/dev.ts         one-command developer workflow
```

## Migrations

Files are named `NNN_description.sql`, ordered by the numeric prefix. The runner records a SHA-256
checksum in `schema_migrations`, applies each file in its own transaction, and takes a PostgreSQL
advisory lock so two runners cannot race. **Never edit an applied migration**; add a new one.
A checksum mismatch makes `db:migrate` and `/ready` fail until history is restored.

## Ground rules already enforced

- Money is an integer number of UGX. `packages/shared/src/money.ts` uses `BigInt` for intermediate
  products, rejects fractions and overflow, and applies inclusive tax and discounts.
- Errors use one envelope: `{ "error": { "code", "message", "details", "request_id" } }`.
- Every request gets an `x-request-id` header and a Pino JSON log line.
- The server never returns stack traces or internal messages.
- Architecture decisions live in `docs/adr/`.
- PostgreSQL 16 is the supported database; the schema uses `bigint` for money and `numeric(14,3)`
  for stock quantities.

## Troubleshooting

- **`permission denied` on the Docker socket**: add your user to the `docker` group and log in
  again, or run the database separately and use `SKIP_DOCKER=1`.
- **`/ready` returns 503**: run `pnpm db:migrate`, then check `pnpm db:check`.
- **Node version**: `nvm use` installs/activates Node 24 from `.nvmrc`.
