# Bar POS

A fast, resilient point-of-sale system for bars, built for Uganda shillings (UGX), cash and
mobile money, offline-first selling, and auditable money and stock.

**Current status: M12 — production pilot readiness.** The API skeleton, migration runner,
database container, shared money package, linting, tests and CI are in place. The database enforces
tenant-safe relationships, state checks and permanent financial rows, and ships with guarded demo
data. Authentication, revocable sessions, the role matrix and owner-only user management are
complete. Managers can set up the menu, all roles can open a shift and reconcile cash, and the till
can save tabs or tables, take split cash/mobile-money payments, calculate change, assign a receipt
and deduct stock. Managers can look up a paid receipt, refund selected quantities with optional
restocking, and print refund receipts. Managers can move, merge and split tabs, void unpaid lines
with manager PIN approval, and view sales, open-tab, stock, void/refund and audit reports as JSON or
CSV. Managers can also create stock items, set product recipes, record receipts, adjustments and
wastage, run stock takes, review movement history and act on low-stock alerts. Paid sales taken while
the API is unreachable are written to an IndexedDB outbox and synced later with retry and backoff.
Managers can review sync problems, and a session cannot close until its queued sales sync. An
optional local print agent prints ESC/POS receipts and opens the cash drawer after cash sales. The
pilot can now be built as Docker images, served over HTTPS by Caddy, bootstrapped without demo data,
backed up with encrypted PostgreSQL dumps and checked from outside the host.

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

`pnpm dev` starts PostgreSQL, waits for it, builds the shared packages, applies migrations, then
starts the API (`:3000`) and the Vite back office (`:5173`) with hot reload. The web app proxies
`/api` to the API. `SEED_DEMO=1` additionally loads the demo data (safe to re-run). Run `pnpm dev`
without it for an empty database.

The demo seed is for local development only. It is refused when `NODE_ENV=production` unless
`ALLOW_DEMO_SEED=1` is set explicitly. Demo users are `owner`, `manager` and `cashier`; all use
password `barpos-dev-password` and PIN `1234`. Replace them before any real use.

| URL                                       | Purpose                                 |
| ----------------------------------------- | --------------------------------------- |
| `http://localhost:5173`                   | Back office and register session screen |
| `http://localhost:3000/health`            | Process is up                           |
| `http://localhost:3000/ready`             | Database reachable, migrations current  |
| `http://localhost:3000/api/v1/auth/login` | Password login                          |
| `http://localhost:3000/api/v1/catalog`    | Versioned catalogue for the client      |
| `http://localhost:3000/api/v1/registers`  | Registers available for a session       |
| `http://localhost:3000/api/v1/me`         | Current user with a bearer token        |

Authentication uses `POST /api/v1/auth/login` or `POST /api/v1/auth/pin-login`. Send the returned
token as `Authorization: Bearer <token>`; `GET /api/v1/me` returns the current user and
`POST /api/v1/auth/logout` revokes the session. Owner-only user management lives under
`/api/v1/users`. Pass `business_id` at login only when the same username exists in more than one
business.

If PostgreSQL is already running somewhere else:

```bash
SKIP_DOCKER=1 DATABASE_URL=postgresql://barpos:barpos_dev@localhost:5432/barpos pnpm dev
```

## Production pilot deployment

The production stack is in `docker-compose.prod.yml`. Caddy serves the built web app and proxies
`/api`, `/health` and `/ready`; PostgreSQL and the API are not published directly. Migrations run as
a one-shot service before the API starts. The demo seed is disabled in production.

```bash
cp .env.production.example .env.production
# set SITE_ADDRESS, PostgreSQL credentials, DATABASE_URL and SESSION_SECRET
export COMPOSE='docker compose --env-file .env.production -f docker-compose.prod.yml'
$COMPOSE build
$COMPOSE up -d db
$COMPOSE up migrate
$COMPOSE up -d api web
```

Create the first business, owner and register once. The command refuses to run if users already
exist; do not keep `BOOTSTRAP_*` values in `.env.production`.

```bash
$COMPOSE run --rm --no-deps \
  -e BOOTSTRAP_BUSINESS_NAME='Pilot Bar' \
  -e BOOTSTRAP_OWNER_NAME='Owner Name' \
  -e BOOTSTRAP_OWNER_USERNAME='owner' \
  -e BOOTSTRAP_OWNER_PASSWORD='replace-with-a-unique-password' \
  -e BOOTSTRAP_OWNER_PIN='1234' \
  migrate node dist/bootstrap-cli.js
```

Back up PostgreSQL with `deploy/scripts/backup-db.sh`: it writes age-encrypted, checksummed dumps,
keeps 30 daily and 12 monthly archives, and never leaves the plain dump behind. Restore drills use
`deploy/scripts/restore-db.sh` and only target a `*_restore` database. See
[docs/runbooks/deployment.md](docs/runbooks/deployment.md),
[docs/runbooks/backup-restore.md](docs/runbooks/backup-restore.md),
[docs/runbooks/pilot.md](docs/runbooks/pilot.md),
[docs/runbooks/release-checklist.md](docs/runbooks/release-checklist.md), the
[pilot log](docs/runbooks/pilot-log.md) and the printable
[till quick guide](docs/runbooks/till-quick-guide.md), plus ADR-027.

## Orders, payments and the sell screen

The back office opens on **Sell**. Choose the active register, then tap products to build the order.
A sale can stay open as a tab or table, or go straight to payment. The same screen lists open orders
for the current session, resumes one, or cancels an unpaid order with a reason.

| Route                                 | Purpose                                              |
| ------------------------------------- | ---------------------------------------------------- |
| `POST /orders/sync`                   | Create or update an order; optionally add payments   |
| `GET /orders/open`                    | Open orders, optionally filtered by session/register |
| `GET /orders/:id`                     | Full order with lines and payments                   |
| `GET /orders/lookup?receipt_no=`      | Find a paid order by receipt number                  |
| `POST /orders/:id/refund`             | Refund selected quantities from a paid order         |
| `POST /orders/:id/cancel`             | Cancel an unpaid order with a mandatory reason       |
| `POST /orders/:id/move`               | Move an open order to a table or rename its tab      |
| `POST /orders/:id/merge`              | Merge another open order into this one               |
| `POST /orders/:id/split`              | Split line quantities into a new open order          |
| `POST /orders/:id/lines/:lineId/void` | Void an unpaid line with a reason                    |

The client sends stable UUIDs for the order, lines and payments. The server snapshots product name,
price and tax, recalculates every total, enforces the cashier's discount limit and returns the final
order. Sending the same sync again cannot double-charge or deduct stock twice.

Payments can be split across methods. Cash tendered above the due amount creates a negative cash
change row; the order is paid when confirmed payments cover the total, and only then receives a
receipt number and deducts recipe stock. A payment method that requires a reference is rejected
without one, and confirmed references are unique per business. Once an order has a confirmed
payment its lines lock; a paid or cancelled order is final.

## Refunds, receipts and printing

The **Refunds** screen is available to owners and managers. Choose the register whose open session
will carry the refund, look up the original receipt with `GET /orders/lookup`, then choose the
quantities to return. Each line shows how many units were sold and already refunded; restocking is
on by default and can be disabled per line. The refund needs a reason and a payment method, and a
reference when that method requires one.

`POST /orders/:id/refund` does not edit the original sale. It creates a new paid refund order with
its own `R-` receipt, negative totals, negative lines linked to the original lines by
`refunded_line_id`, and one negative payment when the total is non-zero. The order carries
`refund_of_order_id`, belongs to the refunding session and register, and is audited. Returned stock
is added back through `refund_return` stock movements. Repeating the request with the same refund
UUID returns the existing refund instead of charging twice. An unpaid order, a refund order, an
over-quantity refund and a cashier without `refund:create` are rejected.

Both the sale-complete and refund-complete screens have a **Browser print** action using the browser
print dialog. Print CSS targets an 80 mm receipt and hides the application chrome, so a normal
browser or a thermal printer driver can produce the receipt. Receipt header, footer, address, phone
and TIN come from catalogue settings.

### Local receipt printer

An optional local agent adds silent ESC/POS printing and a cash-drawer kick. It supports a network
printer on port `9100` or a file device such as `/dev/usb/lp0` on Linux. Bluetooth-only printers are
not supported. Browser print remains available when the agent is off or unreachable.

> **Hardware validation pending:** M11 has automated coverage, but it has not yet been tested on a
> physical ESC/POS printer and cash drawer. Before treating M11 as complete, print over TCP `9100`
> and USB, verify long-line wrapping and paper width, confirm the drawer opens for a cash sale and
> stays closed for a mobile-money sale and a refund, and verify that a stopped agent does not block
> a sale.

Build the shared packages and start the agent:

```bash
pnpm build:deps
pnpm --filter @barpos/print-agent dev
```

Set the printer transport in `.env` (or in the environment of the agent process). For a network
printer:

```bash
PRINT_AGENT_PRINTER_HOST=192.168.1.50
PRINT_AGENT_PRINTER_PORT=9100
```

For a Linux USB printer:

```bash
PRINT_AGENT_PRINTER_PATH=/dev/usb/lp0
```

The user running the agent must have write access to the device (often the `lp` group). Connect the
cash drawer to the receipt printer's drawer port; the agent sends the standard ESC/POS kick command.

The agent listens on `127.0.0.1:9101` by default. `PRINT_AGENT_ORIGINS` controls which browser
origins may call it, and `PRINT_AGENT_TOKEN` optionally requires a bearer token. Set
`PRINT_AGENT_WIDTH=48` for 80 mm paper, or lower it for narrower paper. The drawer kick uses
`PRINT_AGENT_DRAWER_PIN` and the configurable on/off pulse times.

Open **Register and cash**, enter the agent address and token, save, then use **Test connection**,
**Test print** and **Open drawer**. Enable **Use the print agent** for manual **Print to printer**
actions. Enable **Print receipt automatically after a sale** for silent printing, and **Open drawer
after cash sales** to kick the drawer only when the sale contains a confirmed cash payment. Refund
receipts never open the drawer. The agent exposes `GET /health`, `POST /print/receipt` and
`POST /drawer/open`; it does not store sales or connect to the API database.

If the agent is unavailable, the sale is still complete. The screen shows the print error and the
operator can use browser print or retry after fixing the agent. Keep the agent on a trusted local
network and do not expose its port to the internet.

## Tab operations and voids

Managers and owners can move an open order between tables, rename its tab, merge two open tabs in the
same session into one, or split selected line quantities into a new open order. Merge and split work
only before the first confirmed payment; the server recalculates both orders and writes an audit
event. The source of a merge is cancelled with a permanent `Merged into ...` reason, while a split
leaves at least one item on the original order.

A cashier can void an unpaid line by supplying a reason and a manager username/PIN in the same
request. Managers and owners with `orders:void:approve` can void directly without an approval block.
The line is soft-voided, the order total is recalculated and the approver is stored in `voided_by`.
Paid orders must be refunded instead of edited.

## Management reports

The **Reports** screen is available to owners and managers. It accepts an inclusive date range in the
business timezone and displays sales summaries by day, product, category, staff, hour and payment
method; live open tabs; stock levels and wastage/adjustment variance; voids, refunds and discounts
with reasons; and the audit log.

| Route                        | Permission     | CSV output                           |
| ---------------------------- | -------------- | ------------------------------------ |
| `GET /reports/sales`         | `reports:view` | Daily sales summary                  |
| `GET /reports/open-tabs`     | `reports:view` | Live open tabs                       |
| `GET /reports/stock`         | `reports:view` | Stock levels and variance            |
| `GET /reports/voids-refunds` | `reports:view` | Voids, refunds and discounts         |
| `GET /reports/audit`         | `audit:view`   | Audit events, optional action filter |

Pass `format=csv` to download any report. CSV responses set `text/csv` and an attachment filename.
The audit route also accepts `action` (for example `order.line_voided`) and `entity_type` filters.

## Stock and recipes

The **Stock and recipes** screen is available to owners and managers. Stock items use a base unit of
`ml`, `g` or `unit`; amounts are decimals with at most three places. The screen shows on-hand and
reorder levels, flags items at or below reorder (or below zero), records receipts, adjustments,
wastage and stock takes, and lists movement history. Opening stock is recorded as an `opening`
movement instead of writing the balance directly.

| Route                             | Permission     | Purpose                                        |
| --------------------------------- | -------------- | ---------------------------------------------- |
| `GET /stock-items`                | `stock:manage` | Stock levels and low/negative flags            |
| `POST /stock-items`               | `stock:manage` | Create an item, optionally with opening stock  |
| `PATCH /stock-items/:id`          | `stock:manage` | Rename, set reorder level or archive           |
| `GET /stock-items/:id/movements`  | `stock:manage` | Movement history, newest first (`limit` 1–500) |
| `POST /stock-items/:id/movements` | `stock:manage` | Receipt, adjustment, wastage or stock take     |
| `GET /products/:id/recipe`        | `stock:manage` | Current recipe for a stock-tracked product     |
| `PUT /products/:id/recipe`        | `stock:manage` | Replace a recipe; `{ "items": [] }` clears it  |

A movement body uses `kind` plus `quantity` and a mandatory `reason`: `receipt` and `wastage` take a
positive quantity, `adjustment` is signed, and `stock_take` takes `counted_quantity` instead. The
server stores wastage as a negative `wastage` movement and a stock take as the difference in an
`adjustment` movement. An optional client UUID makes a movement retry idempotent. Recipes may use
active stock items only and require the product to have stock tracking enabled. Selling a paid order
deducts recipe quantities in the payment transaction; a refund with restock enabled returns them.
Stock movements are append-only; correct a mistake with a new adjustment rather than editing history.

## Offline selling

The web app keeps a local copy of the signed-in user, catalogue, registers, current session and open
orders. Synchronous reads use a small `localStorage` mirror for fast startup; every write is also
stored in the `barpos-offline` IndexedDB database. Business-scoped keys keep tenants apart, and the
cached user is only reused when it belongs to the stored bearer token. If the API is unreachable, the
cached catalogue and open orders keep the till usable. The topbar shows online/offline state and the
number of queued sales or sync problems, and **Reload data** refreshes the local copy on demand.

When a fully paid sale fails with a network error, the complete `orders/sync` payload is written to
the IndexedDB outbox and the receipt shows a local reference such as `L-AB12-0001`. Each local
receipt is mapped to the official server receipt after sync and the mapping is retained in
IndexedDB. Queued sales are replayed sequentially in queue order, automatically when the browser
comes online and every 30 seconds while online. Network failures stop the flush and leave the queue
intact; server errors that may be temporary use exponential backoff; validation failures become
**sync problems** that a manager or owner can retry or archive with a note. Archived problems remain
stored in IndexedDB rather than being silently discarded.

Opening a register session and closing it require connectivity. The close action is blocked while
the local outbox contains any unsent or failed sale, and the UI explains why. Partially paid sales,
refunds and inventory-changing back-office actions are not queued; they still require the API. The
production service worker caches the app shell and offers an explicit **Reload update** action when
a new version is waiting; it never reloads a till automatically mid-sale.

## Sessions and cash

A shift belongs to one register. Opening a session records the cashier, opening time and opening
cash, and the database allows only one open or closing session per register. The number format is
`S-000001`, allocated from the business `session` counter inside the same transaction. A client that
loses the open response can call `GET /sessions/current?register_id=<uuid>`.

| Route                                      | Purpose                                        |
| ------------------------------------------ | ---------------------------------------------- |
| `GET /registers`                           | List registers for the signed-in business      |
| `POST /sessions`                           | Open with `register_id`, `opening_cash`, note  |
| `GET /sessions/current?register_id=<uuid>` | Current open session for a register, or `null` |
| `POST /sessions/:id/close-preview`         | Expected cash, cash movements and open orders  |
| `POST /sessions/:id/close`                 | Counted cash and note; stores the report       |
| `GET /sessions/:id/report`                 | Stored closing report; cashier own, manager+   |
| `POST /sessions/:id/cash-movements`        | Cash in or out with a mandatory reason         |

Expected cash is `opening_cash + confirmed cash payments + cash in - cash out`. Only payment
methods flagged `is_cash` count as cash payments; negative change rows and cash refunds reduce the
expectation. A session cannot close while any order is still open. The closing report stores the
order, payment, reference, voided-line and cash reconciliation snapshot, and flags a difference at
or above `CASH_DIFF_ALERT_UGX` (default 2,000 UGX). Closed sessions are read-only except for notes.
Cash in/out is idempotent when the client supplies the movement UUID.

## Catalogue API and back office

Owners and managers can manage the menu; cashiers can read the catalogue. All catalogue routes use
the `/api/v1` base path and the normal bearer token.

| Route                          | Purpose                                 |
| ------------------------------ | --------------------------------------- |
| `GET /catalog?since=<version>` | Full catalogue at `since=0`, or a delta |
| `POST /categories`             | Create a category                       |
| `PATCH /categories/:id`        | Rename, re-parent, re-colour or archive |
| `POST /products`               | Create a product                        |
| `PATCH /products/:id`          | Change price, category, tax or archive  |
| `POST /products/import`        | Import products from CSV                |
| `POST /payment-methods`        | Create a payment method                 |
| `PATCH /payment-methods/:id`   | Edit or archive a payment method        |
| `POST /tables`                 | Create a table                          |
| `PATCH /tables/:id`            | Edit or archive a table                 |

Every catalogue row carries a `catalog_version`. A write bumps the business version in one
transaction, so a client can send the version it last stored and receive only rows that changed.
The back office asks for `since=0` and replaces its cache. Settings are always returned because
they are not versioned in M3. Archived rows remain in the catalogue with `active: false`; clients
filter them for the till. Categories cannot be archived while they still have active products.

The CSV import accepts `text/csv` (or JSON `{ "csv": "..." }`) with a `name`, `category` and
`price` header; `tax_rate_bp`, `barcode`, `family`, `track_stock`, `color`, `image_url`,
`sort_order` and `active` are optional. Categories are matched by name, prices are whole UGX, and
bad rows are reported by row number without rolling back successful rows. A single import is
limited to 5000 rows.

```csv
name,category,price,tax_rate_bp,barcode,family,track_stock,color,image_url,sort_order,active
Mojito,Cocktails,10000,1800,,,false,#b33a5b,,7,true
```

## Scripts

| Command             | What it does                                                      |
| ------------------- | ----------------------------------------------------------------- |
| `pnpm dev`          | Start database, migrate, run API and back office in watch mode    |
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
    src/catalog/       catalogue service, CSV parser and importer
    src/sessions/      session opening, cash movements, close reports
    src/orders/        order sync, payments, receipts, stock and tab operations
    src/reports/       management report queries and CSV formatting
    src/stock/         stock items, movements, recipes and stock takes
    src/routes/        parse, validate, check role, call a service
    src/plugins/       request id, error handler, auth middleware
    src/db/            Kysely and PostgreSQL connection
    test/              API tests against real PostgreSQL
  web/                 Vite + React back office and register screen
    public/sw.js       production app-shell service worker and update handshake
    src/screens/       sell, refunds, reports, stock/recipes, register/cash, categories, products, payment methods, tables
    src/api.ts         fetch client with the shared error envelope
    src/auth.tsx       bearer session and current user
    src/cache.ts       localStorage mirror plus IndexedDB cache
    src/idb.ts         IndexedDB stores and request helpers
    src/offline.ts     paid-sale outbox, backoff, receipt mapping and sync problems
    src/useOutbox.ts   outbox queries, counts, online status and automatic sync
    src/sw-update.ts   service worker registration and update prompt
packages/
  shared/              money helpers, error codes, Zod schemas
db/
  migrations/          versioned, checksummed SQL
  seed/                guarded demo data
  src/                 migration and seed runners
  test/                migration, seed and constraint tests
docs/
  adr/                 architecture decision records
deploy/
  Caddyfile            HTTPS, SPA assets and API reverse proxy
  scripts/             encrypted backup, restore drill and health checks
scripts/dev.ts         one-command developer workflow
docker-compose.prod.yml production pilot stack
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

`004_catalog_version.sql` adds the per-business catalogue version, stamps every category, product,
payment method and table row with the version at which it changed, and adds the single-cash-method
constraint. Catalogue rows cannot be deleted. New businesses get a version row automatically.

`005_session_reports.sql` stores the closing report on each session, requires an open session for
cash movements, and blocks changes to the financial fields and report of a closed session. Only the
opening and closing notes remain editable after close. M6 adds no schema change: refund lines reuse
the existing `refunded_line_id`, negative order/payment values and `refund_return` stock movement
kind already permitted by the M1–M5 schema. M7 and M8 also need no schema change: tab operations
reuse existing order/line fields, and reports read existing orders, payments, stock movements and
audit rows. M9 needs no schema change either: it writes the existing `opening`, `receipt`,
`adjustment` and `wastage` movement kinds, stores stock takes as adjustments, and replaces existing
recipe rows. M10 also needs no schema change: the outbox, receipt mappings, sync problems and local
cache live only in the browser's IndexedDB.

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
- Catalogue writes bump a monotonic per-business version, so offline clients sync deltas without
  relying on wall-clock timestamps.
- Products and categories are archived instead of deleted; a category with active products cannot
  be archived, and duplicate barcodes are rejected per business.
- CSV imports validate every row, match categories by name and never parse money as a float.
- Sessions enforce one open shift per register, block close with open orders, and store a closing
  report containing payments, references, voided lines and the cash reconciliation.
- Orders are recalculated on the server, keep stable client UUIDs, lock their lines after the first
  payment, assign one receipt on payment and deduct recipe stock in the same transaction.
- Refunds are new negative paid orders, never edits to the original sale. They consume their own
  receipt, return stock optionally and are idempotent by refund UUID.
- Tab moves, merges and splits are transactional, tenant-scoped and audited; merges leave the source
  cancelled, and splits preserve line snapshots and leave items on the original tab.
- Voiding an unpaid line requires a reason and either an approving manager PIN or a manager/owner
  session; paid orders are never edited.
- Management reports are manager/owner only, date ranges use the business timezone, and every
  report has a CSV export.
- Stock movements are append-only and tenant-scoped; receipts, adjustments, wastage and stock takes
  lock the stock item, update the cached balance and write an audit row in one transaction.
- Paid sales can wait in a browser outbox when the API is unreachable; queued payloads are replayed
  through the same idempotent `orders/sync` contract and only fully paid sales are accepted.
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
