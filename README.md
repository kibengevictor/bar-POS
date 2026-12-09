# Bar POS

A fast, resilient point-of-sale system for bars, built for Uganda shillings (UGX), cash and
mobile money, offline-first selling, and auditable money and stock.

**Current status: M2 — authentication and users.** The API skeleton, migration runner, database
container, shared money package, linting, tests and CI are in place. The database enforces
tenant-safe relationships, state checks and permanent financial rows, and ships with guarded demo
data. Username/password login, PIN login with lockout, revocable bearer sessions, the role matrix
and owner-only user management are in place. The register, catalogue and back office arrive in
later milestones (see the project documentation).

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
SEED_DEMO=1 pnpm dev
```

`pnpm dev` starts PostgreSQL, waits for it, builds the shared packages, applies migrations and
starts the API with hot reload. `SEED_DEMO=1` additionally loads the demo data (safe to re-run).
Run `pnpm dev` without it for an empty database.

The demo seed is for local development only. It is refused when `NODE_ENV=production` unless
`ALLOW_DEMO_SEED=1` is set explicitly. Demo users are `owner`, `manager` and `cashier`; all use
password `barpos-dev-password` and PIN `1234`. Replace them before any real use.

| URL                                       | Purpose                                |
| ----------------------------------------- | -------------------------------------- |
| `http://localhost:3000/health`            | Process is up                          |
| `http://localhost:3000/ready`             | Database reachable, migrations current |
| `http://localhost:3000/api/v1/auth/login` | Password login                         |
| `http://localhost:3000/api/v1/me`         | Current user with a bearer token       |

Authentication uses `POST /api/v1/auth/login` or `POST /api/v1/auth/pin-login`. Send the returned
token as `Authorization: Bearer <token>`; `GET /api/v1/me` returns the current user and
`POST /api/v1/auth/logout` revokes the session. Owner-only user management lives under
`/api/v1/users`. Pass `business_id` at login only when the same username exists in more than one
business.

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
| `pnpm db:seed`      | Load guarded, idempotent demo data into the configured database   |

`DATABASE_URL` is required for `pnpm db:migrate`, `pnpm db:check`, the database tests and `/ready`.
The database tests create and drop throwaway databases, so they need a role with `CREATEDB`
(the Compose development user has it).

## Repository layout

```text
apps/
  api/                 Fastify server
    src/auth/          hashing, tokens, permissions and auth service
    src/users/         owner-only staff management
    src/routes/        parse, validate, check role, call a service
    src/plugins/       request id, error handler, auth middleware
    src/db/            Kysely and PostgreSQL connection
    test/              API tests against real PostgreSQL
packages/
  shared/              money helpers, error codes, Zod schemas
db/
  migrations/          versioned, checksummed SQL
  seed/                guarded demo data
  src/                 migration and seed runners
  test/                migration, seed and constraint tests
docs/
  adr/                 architecture decision records
scripts/dev.ts         one-command developer workflow
```

## Migrations

Files are named `NNN_description.sql`, ordered by the numeric prefix. The runner records a SHA-256
checksum in `schema_migrations`, applies each file in its own transaction, and takes a PostgreSQL
advisory lock so two runners cannot race. **Never edit an applied migration**; add a new one.
A checksum mismatch makes `db:migrate` and `/ready` fail until history is restored.

`002_schema_hardening.sql` adds `business_id` to `order_lines` and `recipe_items`, composite
tenant-aware foreign keys, payment-method enablement per register, state and value checks, a unique
confirmed payment reference per business, and delete guards for financial rows.

`003_auth_sessions.sql` adds revocable server-side sessions, persists PIN failure counts and lockout
windows, and blocks deletes of user rows so history remains attributable.

## Ground rules already enforced

- Money is an integer number of UGX. `packages/shared/src/money.ts` uses `BigInt` for intermediate
  products, rejects fractions and overflow, and applies inclusive tax and discounts.
- Every tenant table carries `business_id`, and composite foreign keys prevent cross-business
  references.
- Paid orders require a receipt, payer and payment time; closed sessions require counted cash.
- Confirmed payment references are unique per business, and financial rows cannot be deleted.
- Passwords and PINs are hashed with Argon2id; only an HMAC of each opaque bearer token is stored.
- Every protected route resolves the bearer session and checks the server-side permission matrix;
  user management is owner-only. PIN login locks for 15 minutes after `PIN_MAX_ATTEMPTS` failures.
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
