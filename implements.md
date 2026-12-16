# Bar POS implementation record

This document records what is implemented in this repository, how the main parts work, and why they
were built that way. It covers the complete M0-M12 delivery present in the working tree, including
the production packaging and pilot-readiness work.

The source requirements are in `Bar_POS_Project_Documentation_v0.2.docx`. Requirement references
use the document's IDs:

- `FR-*` functional requirements.
- `NFR-*` non-functional requirements.
- `BR-*` business rules.
- `AT-*` acceptance scenarios.
- `ADR-*` decisions under `docs/adr/`.

## 1. Purpose and scope

The product is a point-of-sale system for a single bar, priced in Ugandan shillings (UGX), with cash
and manual mobile-money payments, offline selling, stock deduction, refunds, reports, local thermal
printing and a cash drawer. The implementation targets one business per installation but keeps
business IDs on every tenant table so later multi-business isolation is not a schema rewrite.

The system is deliberately small enough to operate on one cloud VPS during the pilot. It is not a
multi-branch ERP, does not integrate directly with mobile-money providers, does not issue EFRIS
receipts, and does not include waiter handhelds or card terminals. Those are explicitly later work
in the source roadmap.

## 2. High-level architecture

```text
Browser / Android tablet
  |
  | HTTPS
  v
Caddy web container
  |-- static Vite build and service worker
  |-- /api/* reverse proxy
  |-- /health and /ready reverse proxy
  v
Fastify API container
  |
  | PostgreSQL protocol (private Docker network)
  v
PostgreSQL 16

Till computer (separate, local only)
  Browser --> print agent (127.0.0.1:9101) --> ESC/POS printer/drawer
```

Main stack choices:

| Area            | Implementation                                | Why                                                                         |
| --------------- | --------------------------------------------- | --------------------------------------------------------------------------- |
| Language        | TypeScript in strict mode across the monorepo | Shared contracts and fewer runtime type errors (NFR-MNT-01)                 |
| Package manager | pnpm 12 workspace                             | Reproducible installs and package deployment for containers                 |
| API             | Fastify, Zod, Pino                            | Small typed HTTP surface, request validation and JSON logs (ADR-009)        |
| Database        | PostgreSQL 16                                 | Transactions, constraints, partial indexes and reliable reporting (ADR-002) |
| Query layer     | Kysely with a typed `Database` schema         | Explicit SQL, typed rows and easy transaction control (ADR-010)             |
| Front end       | React, Vite, TanStack Query                   | Fast tablet UI, server-state caching and a static production build          |
| Tests           | Vitest plus real PostgreSQL                   | Catches constraints, locking and transaction bugs that mocks miss           |
| Dev database    | Docker Compose PostgreSQL                     | One-command local setup and CI parity                                       |

## 3. Delivery by milestone

### M0 - Foundations

Implemented the pnpm workspace, strict TypeScript configs, ESLint, Prettier, Vitest, a development
PostgreSQL Compose file, the first health endpoint, the migration runner and GitHub Actions CI.
The `pnpm dev` script starts the database, builds the shared packages, applies migrations, and runs
the API and web app together.

Why: the project needs a repeatable local environment and CI before money and stock logic is added
(NFR-MNT-01).

### M1 - Schema, constraints and demo seed

Added `001_init.sql`, later hardened by `002_schema_hardening.sql`, covering businesses, users,
registers, tables, payment methods, categories, products, recipes, stock, sessions, cash movements,
orders, order lines, payments, counters and the audit log.

Key database rules:

- Money columns are `bigint`; stock is `numeric(14,3)` (BR-04).
- Every tenant row carries `business_id`; composite foreign keys prevent cross-business references
  (NFR-SEC-02, BR-15).
- Financial and stock rows cannot be deleted or freely rewritten. PostgreSQL triggers enforce this
  (BR-07, BR-13, NFR-DATA-01).
- Paid orders require a receipt number, payment time and paid timestamp.
- Confirmed payment references are unique per business.
- One open/closing session per register is enforced by a partial unique index (BR-10).
- One cash payment method per business and one register enablement row per method/register.
- A guarded, idempotent demo seed provides a realistic menu, users, register, stock and recipes for
  local development. It refuses production unless explicitly overridden (ADR-014).

Why: most correctness is pushed into the database so API bugs cannot silently create cross-tenant,
duplicate, deleted or fractional financial data (BR-01 to BR-15).

### M2 - Authentication, users and permissions

Implemented password login, PIN login, opaque bearer sessions, logout, current-user lookup and
owner-only staff management.

How:

- Passwords and PINs use Argon2id through `@node-rs/argon2` with memory cost 19456 KiB, time cost 2,
  parallelism 1 and a 32-byte output.
- A dummy hash is verified for unknown usernames so a missing account and a wrong password take
  similar work and do not reveal account existence.
- Sessions use 32 random bytes encoded as base64url. Only an HMAC-SHA256 of the token is stored, so a
  database read cannot recover live bearer tokens.
- Tokens have a configurable TTL, default 480 minutes, and are revoked on logout.
- PIN failures are counted on the user row; `PIN_MAX_ATTEMPTS` failures lock PIN use for 15 minutes.
- The server checks a role/permission matrix on every protected route. Roles are cashier, manager and
  owner; permissions are additive.
- Users are deactivated, never hard-deleted (FR-AUTH-05, BR-17).

Why: authentication, revocation and server-side authorization are required for a shared till and for
safe manager approvals (FR-AUTH-01 to FR-AUTH-05, NFR-SEC-01, BR-15). ADR-015 records these decisions.

### M3 - Catalogue and back office

Implemented categories, products, payment methods and tables, a versioned catalogue API, CSV import,
and the first React back-office screens.

How:

- `catalog_versions` stores one row per business. Triggers bump the version when categories, products,
  payment methods or tables change.
- `GET /catalog?since=<version>` returns only changed rows for offline clients.
- Products support price in whole UGX, tax rate in basis points, barcode, family label, colour, image
  URL, sort order, stock tracking and active/archive state.
- Categories support parent, sort order, colour and image. Cycles and cross-business parents are
  rejected.
- CSV import parses every row, reports row-level errors and does not roll back successful rows. Prices
  must be whole UGX; categories are matched by name; imports are capped at 5000 rows.
- Archive operations preserve history and are audited.

Why: a manager must be able to set up a real menu without SQL (FR-CAT-01 to FR-CAT-07, ADR-016,
ADR-017). Versioned deltas keep the offline register from downloading the whole catalogue repeatedly.

### M4 - Sessions and cash

Implemented register selection, session open, current session, close preview, close and stored closing
reports, plus cash in/out movements.

How:

- Opening a session records opening cash, an optional note, the user and a per-business session
  number. The partial unique index prevents two open sessions on one register.
- Cash in/out requires a positive amount and a reason. It is tied to the open session and user.
- Expected cash is calculated from opening cash, confirmed cash payments (including negative change
  rows), cash in and cash out. Only methods flagged `is_cash` count.
- Close preview shows expected cash, counted cash and difference, plus open orders.
- Close is refused while any order is open. A closed session cannot receive new cash, orders or
  payments, and its financial fields and stored report are immutable.
- The closing report is stored as JSONB so later report logic changes do not rewrite history.

Why: cash reconciliation must be auditable and reproducible (FR-SES-01 to FR-SES-07, FR-CASH-01 to
FR-CASH-03, BR-09 to BR-11). ADR-018 records the design.

### M5 - Orders, payments and receipts

Implemented the order sync endpoint and the Sell screen.

How:

- The client generates stable UUIDs for orders, lines and payments. Re-sending the same order UUID
  updates or ignores the existing row rather than creating a duplicate (BR-06).
- The server ignores client totals and recalculates line price, discount, tax, order total, tax total,
  paid total and change from catalog snapshots (BR-01).
- Cash overpayment becomes a negative cash payment with `is_change = true` (BR-03).
- An order becomes paid only when confirmed payments sum to the total (BR-02).
- On payment, the server writes the receipt number from the per-business counter, assigns payer and
  paid time, locks the lines and deducts recipe stock in the same database transaction (BR-05,
  BR-14).
- Partial payments leave the order open and lock the lines after the first confirmed payment.
- Mobile-money methods can require a reference; confirmed references are unique per business.
- Cashier discount limits are enforced from `max_discount_bp`.
- Order sync also supports cancellation of unpaid orders with a reason.

Why: retries, offline replay and double-taps must never double-charge or deduct stock twice
(FR-ORD-01, FR-ORD-06, FR-ORD-08, FR-PAY-01 to FR-PAY-06, BR-01 to BR-06, NFR-REL-01). ADR-019
records the design.

### M6 - Refunds, browser printing and paid-sale outbox

Implemented refunds, browser receipt printing and the first offline sale queue.

How:

- A refund is a new paid order with negative lines and payments, linked to the original lines. It gets
  its own `R-` receipt; the original sale is untouched (BR-07).
- Refunds can only draw from one original order and cannot exceed sold quantity minus earlier
  refunds (FR-REF-01 to FR-REF-03).
- Refund requests need a reason and manager/owner permission. Repeating the same refund UUID returns
  the existing refund (FR-REF-04).
- Returned stock is added back through `refund_return` movements when restocking is selected.
- Browser print CSS targets 80 mm receipts and hides application chrome.
- Paid sales that fail on the network are saved in IndexedDB with a local `L-` receipt and replayed
  later. The official server receipt replaces the local one after sync.

Why: paid records are immutable, so corrections must be new refund orders; and a network drop must not
lose a completed sale (FR-REF, NFR-REL-01, NFR-REL-02, BR-07).

### M7 - Tabs, tables, merges, splits and approved voids

Implemented order move, merge, split and line voids.

How:

- Open orders can be moved between tables or renamed as tabs. Each operation checks order state,
  version and tenant scope.
- Merge combines lines into the target and cancels the source with a permanent reason.
- Split copies selected quantities into a new open order and is idempotent by client UUID.
- Unpaid lines can be voided with a reason. A cashier needs a manager username/PIN; a manager or owner
  with the approval permission can void directly. The line is soft-voided, totals are recalculated,
  the approver is stored and an audit row is written.
- Paid orders cannot be edited; they must be refunded.

Why: split bills and bar/kitchen corrections are normal operations, but they must be auditable and
must not mutate paid financial history (FR-ORD-02, FR-ORD-05, FR-ORD-07, BR-07, BR-12). ADR-022.

### M8 - Management reports

Implemented report APIs, CSV exports and a Reports screen.

How:

- Reports cover sales by day, product, category, staff, hour and payment method; open tabs; stock
  levels and variance; voids, refunds and discounts; and audit events.
- Date ranges are interpreted in the business timezone. CSV responses use `text/csv` and an
  attachment filename.
- Reports are manager/owner only and read operational tables rather than a separate reporting store.

Why: the owner must answer daily trading questions and reconcile the till without ad-hoc SQL
(FR-REP-01 to FR-REP-06, NFR-USE-02). ADR-023.

### M9 - Stock, recipes and movements

Implemented stock items, recipes, append-only movements, stock takes and low-stock reporting.

How:

- Stock items use `ml`, `g` or `unit`, with quantities limited to three decimal places.
- Receipts and wastage take positive quantities; adjustments are signed; stock takes use a counted
  quantity. Every movement has a reason and is idempotent by optional client UUID.
- A stock item row is locked while its movement is written, so concurrent movements cannot lose
  updates. The on-hand balance is the sum of append-only movements.
- Product recipes replace atomically. Selling deducts ingredient stock in the order transaction;
  restocked refunds return it.
- Products expose low and negative stock flags; stock reports include variance.

Why: bar stock must match sales and wastage without editable balance fields or lost updates
(FR-STK-01 to FR-STK-06, BR-13). ADR-024.

### M10 - IndexedDB offline queue and app shell

Replaced the first local-storage outbox with an IndexedDB database and added service-worker caching.

How:

- IndexedDB database `barpos-offline` has outbox, receipt mapping, sync problems and cache stores.
- Paid sales replay sequentially with exponential backoff on transient failures, on reconnect and
  every 30 seconds.
- Cashiers see the queue and sync status. Managers/owners can retry or archive a problem with a note.
- The service worker caches the app shell, serves it on navigation failure, prompts before applying
  an update and never reloads mid-sale.
- User, catalogue, register, session and open-order data are cached for offline reloads.
- Session close is blocked while sales are unsynced or failed. Opening and closing a session require
  connectivity.

Why: a full shift must survive a network outage without duplicate or lost paid sales (NFR-REL-01,
NFR-REL-02, FR-ORD-04). ADR-025 supersedes ADR-021.

### M11 - Local ESC/POS print agent and cash drawer

Implemented a small local agent and wired it into the web app.

How:

- `@barpos/print-agent` is a Fastify service listening on `127.0.0.1:9101` by default.
- It supports raw TCP printers on port 9100 and file devices such as `/dev/usb/lp0`.
- The shared receipt schema is rendered to ESC/POS with configurable paper width, cut command and
  drawer-kick pulse.
- Jobs are serialized through a queue. `GET /health`, `POST /print/receipt` and `POST /drawer/open`
  are the whole API.
- Browser origins are allow-listed and an optional bearer token protects print/drawer requests.
- The web app stores the agent URL, token and behaviour flags locally. It can test connection, print
  a test receipt and open the drawer.
- Automatic receipt printing is optional. The drawer opens only for a completed sale containing a
  confirmed cash payment; refunds print but never open the drawer.
- Browser print remains the fallback if the agent is missing or fails.

Why: silent printing and drawer kicks need local hardware access that a browser cannot provide
(FR-PRN-01, FR-PRN-03, ADR-007, ADR-026). The agent is local infrastructure and is never exposed to
the internet.

### M12 - Production packaging, bootstrap, backups and pilot operations

Implemented the deployment and operational layer.

How:

- `apps/api/Dockerfile` builds the workspace and uses `pnpm deploy --prod` to produce a runtime image
  containing compiled API code, shared packages and `@barpos/db` migrations.
- `apps/web/Dockerfile` builds the static app and serves it from Caddy.
- `docker-compose.prod.yml` runs PostgreSQL, a one-shot migration service, the API and Caddy. Only
  ports 80/443 are published. PostgreSQL and port 3000 stay private.
- The API runs as a non-root user with a read-only filesystem, writable `/tmp` tmpfs and
  `no-new-privileges`. Docker logs rotate at 10 MB with five files.
- Caddy handles automatic TLS, security headers, SPA fallback, immutable asset caching, no-cache for
  the app shell and reverse proxying for `/api`, `/health` and `/ready`.
- Migrations run before the API starts; the API waits for successful completion.
- `apps/api/src/bootstrap-cli.ts` creates the first business, owner and register in one transaction
  when the database has no users. It refuses to run afterwards and never uses the demo seed.
- `deploy/scripts/backup-db.sh` takes `pg_dump --format=custom`, encrypts with `age`, verifies the
  dump is non-empty, writes a portable checksum and keeps 30 daily/12 monthly archives.
- `deploy/scripts/restore-db.sh` verifies the checksum, decrypts, recreates a `*_restore` database,
  restores with `--exit-on-error`, verifies migrations and refuses to target production names.
- `deploy/scripts/check-backups.sh` alerts when the newest archive is stale, empty, missing a
  checksum or fails its checksum.
- `deploy/scripts/check-health.sh` checks `/health`, `/ready` and the web root.
- Runbooks cover deployment, backup/restore, releases, the one-week pilot, a pilot log and a printable
  till quick guide.
- CI validates formatting, lint, types, build, migrations, seed, tests, shell syntax and the rendered
  production Compose configuration.

Why: the pilot needs HTTPS, a repeatable deployment, a first-owner path without demo data, and a
restore that has been designed before it is needed (NFR-REL-03, NFR-SEC-01, NFR-MNT-01,
NFR-DATA-01). ADR-027.

## 4. Data model

The database is the source of truth. The main table groups are:

| Group                  | Tables                                                               | Notes                                                                 |
| ---------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Tenancy and people     | `businesses`, `users`, `auth_sessions`                               | One business per installation; users belong to one business           |
| Catalogue              | `categories`, `products`, `catalog_versions`                         | Products archive instead of deleting; version triggers support deltas |
| Registers and payments | `registers`, `payment_methods`, `register_payment_methods`, `tables` | One cash method per business; methods enabled per register            |
| Sessions               | `sessions`, `cash_movements`                                         | Partial unique index for one open session per register                |
| Orders                 | `orders`, `order_lines`, `payments`, `counters`                      | Server totals, receipt counters, line/payment snapshots               |
| Stock                  | `stock_items`, `stock_movements`, `recipe_items`                     | Append-only movements; recipes link products to stock                 |
| Audit/history          | `audit_log`, `schema_migrations`                                     | Audit and stock tables are append-only                                |

Important invariants:

- `business_id` is on every tenant table, with composite foreign keys such as
  `(business_id, session_id)` (NFR-SEC-02, BR-15).
- Financial rows have no delete path. Paid orders and closed sessions have immutability triggers
  (BR-07, NFR-DATA-01).
- Payment references are unique per business only when confirmed.
- Receipt numbers are unique per business and assigned only on payment; the counter is updated in the
  same transaction (BR-14).
- `stock_movements` are append-only; the cached on-hand value is derived from movements (BR-13).
- `audit_log` is append-only and records who, what, when, entity and reason (BR-12, NFR-AUD-01).

## 5. Money and calculations

`packages/shared/src/money.ts` is the only money arithmetic layer.

- Values are integer UGX and JavaScript `number`-safe; intermediate multiplication uses `BigInt`.
- Fractions, negative prices, unsafe integers and overflow are rejected.
- Tax is inclusive and applied using basis points.
- Line discounts, tax, totals, change and refund symmetry have unit and property-based tests.
- PostgreSQL stores money as `bigint`; Kysely uses a safe `int8` parser so values do not become
  imprecise strings or floats.

Why: `BR-04` forbids floating-point money. Shared code means the web client can preview totals while
the API remains authoritative (`BR-01`).

## 6. Security and audit

- HTTPS is terminated at Caddy in production and the API is not publicly exposed (NFR-SEC-01).
- Passwords and PINs are Argon2id-hashed; tokens are opaque and only their HMAC is stored.
- Every protected endpoint resolves the session and checks the permission matrix on the server.
- Tenant scope is applied to every query and reinforced by composite foreign keys.
- CORS is configurable; production uses the site origin.
- The API never returns stack traces or internal error messages; errors use a stable envelope with a
  request ID.
- Pino logs JSON with request IDs and does not log passwords, PINs or tokens.
- Sensitive actions write an append-only audit row: voids, refunds, price changes, cash in/out,
  session open/close, user and catalogue changes, stock movements and recipe changes.
- PIN/login failures are audited without storing the attempted secret.

Why: `NFR-SEC-01`, `NFR-SEC-02`, `NFR-AUD-01` and `BR-12` require server-side enforcement, isolation
and attributable history.

## 7. API surface

All routes below are under `/api/v1` unless noted.

| Area        | Routes                                                                                               | Main permissions                   |
| ----------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Health      | `GET /health`, `GET /ready`                                                                          | Public                             |
| Auth        | `POST /auth/login`, `POST /auth/pin-login`, `POST /auth/logout`, `GET /me`                           | Public/session                     |
| Users       | `GET/POST /users`, `GET/PATCH /users/:id`                                                            | `users:manage`                     |
| Catalogue   | `GET /catalog`, category/product/payment-method/table CRUD, `POST /products/import`                  | `catalog:manage`, `catalog:import` |
| Registers   | `GET /registers`, current session, open/close-preview/close/report, cash in/out                      | Session permissions                |
| Orders      | `POST /orders/sync`, open list/detail, lookup, cancel, refund, move, merge, split, line void         | Role-dependent                     |
| Reports     | `/reports/sales`, `/reports/open-tabs`, `/reports/stock`, `/reports/voids-refunds`, `/reports/audit` | `reports:view`, `audit:view`       |
| Stock       | stock-item CRUD, movements, `/products/:id/recipe`                                                   | `stock:manage`                     |
| Print agent | `GET /health`, `POST /print/receipt`, `POST /drawer/open` at `127.0.0.1:9101`                        | Local origin/token                 |

The API uses Zod schemas from `@barpos/shared` for request bodies and query parameters. This keeps the
web client, API and print agent on the same field names and validation rules.

## 8. Front end

The React back office contains:

- Login and current shift/register selection.
- Sell screen with product search, barcode text search, tabs/tables, line quantities, discounts,
  notes, split payments, cash change, receipt view and reopen/cancel.
- Refunds screen with receipt lookup and per-line return quantities.
- Reports screen with date ranges, tabs and CSV downloads.
- Stock and recipes screen with movements, stock takes, low-stock flags and recipe editing.
- Categories, products, payment methods and tables management.
- Register/cash screen for opening, cash in/out, close preview and stored closing reports.
- Printer settings and print/drawer test actions.
- Offline status, queue count, sync-problem review and service-worker update prompt.

The UI uses a dark colour scheme, large touch targets and an app-shell layout intended for 10-inch
tablets (NFR-USE-01). English text is currently inline in components; externalised translations are
not yet implemented.

## 9. Offline and data loss prevention

The offline path is intentionally conservative:

- Only paid sales enter the outbox. Open orders are cached for display but are not replayed as paid.
- Synced orders keep their client UUID, so server idempotency prevents duplicates.
- Queue replay is sequential; a failed sale blocks later items until it is retried or archived.
- Session close requires connectivity and an empty queue.
- The service worker never force-reloads the page mid-sale.

This supports `NFR-REL-01` and `NFR-REL-02`. The pilot still needs a real network-loss test on the
target tablets and a full-shift endurance run.

## 10. Production deployment and operations

### Containers and TLS

`docker-compose.prod.yml` defines:

- `db`: PostgreSQL 16 with a health check and a named data volume.
- `migrate`: the API image running the packaged migration CLI once.
- `api`: non-root, read-only, waits for migration and database health.
- `web`: Caddy with named data/config volumes, publishing 80/443 and reverse proxying to `api`.

Caddy provides automatic certificates. The site address comes from `SITE_ADDRESS`; only Caddy is
public. The API health check calls `/ready` inside the container.

### First owner

Production never runs the demo seed. The bootstrap CLI validates inputs with the shared user schema,
creates the business, owner and first register in one transaction, and refuses if users exist. Business
name, address, phone, TIN, timezone, receipt header and footer are set at this point.

There is no complete business-settings editing screen yet; changing those fields after bootstrap needs
a deliberate follow-up change. This is recorded under remaining work.

### Backups and restore

- Daily `pg_dump` in custom format.
- Encryption with `age` before the plain dump leaves the host.
- Portable SHA-256 sidecar.
- 30 daily and 12 monthly archives.
- Restore target must end in `_restore`, so a drill cannot overwrite production.
- Restore verifies checksum, decrypts, recreates the target, runs `pg_restore --exit-on-error` and
  checks `schema_migrations`.
- `check-backups.sh` checks freshness, non-empty archive and checksum.

### Monitoring and release

External monitors should watch `/health` every minute and `/ready` every five minutes. `/ready`
returns 503 when PostgreSQL is unavailable or migrations are not current. Docker log rotation is
configured. The release checklist covers automated checks, a production-data copy migration,
backup, acceptance scenarios AT-01 to AT-13, deployment verification and rollback.

## 11. Testing and verification

Current test suites, all run with Vitest:

| Suite                 |   Tests | Coverage focus                                                                     |
| --------------------- | ------: | ---------------------------------------------------------------------------------- |
| `@barpos/shared`      |      22 | Money edge cases, property tests, shared schemas                                   |
| `@barpos/db`          |      24 | Migrations, constraints, seed, append-only guards                                  |
| `@barpos/api`         |      65 | Auth, permissions, catalogue, sessions, orders, refunds, stock, reports, bootstrap |
| `@barpos/web`         |      11 | Offline IndexedDB, sync, printing helpers, update handling                         |
| `@barpos/print-agent` |      12 | ESC/POS rendering, routes, auth, CORS, printer availability                        |
| **Total**             | **134** |                                                                                    |

The final verification run used a real PostgreSQL 16 instance and passed:

```text
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test          # 134 tests
pnpm db:check
```

Additional checks performed:

- `pnpm deploy --prod` contains `dist/server.js`, `dist/bootstrap-cli.js`, the compiled `@barpos/db`
  migration CLI and packaged migrations.
- The bootstrap CLI was run against a fresh migrated database and created one business, owner and
  register; a second run was refused.
- The backup/restore scripts were exercised against local PostgreSQL with a stand-in `age` command:
  backup created a checksummed archive, restore recreated `barpos_restore` and verified all five
  migrations, and a stale or corrupt backup was rejected by the monitor.
- Shell syntax was checked for every deploy script, YAML was parsed, and CI validates the Compose
  configuration.

Not yet verified in this environment:

- Building the Docker images and running the real Compose stack/Caddy certificate flow. Docker
  Compose is unavailable here.
- Running the real `age` binary for encryption/decryption. It is not installed here.
- Physical ESC/POS printer, drawer, scanner, UPS and backup-internet behaviour.
- The one-week pilot and final owner sign-off.

## 12. Requirement traceability

### Functional requirements

| Requirement | Implementation                                      | Status                                                               |
| ----------- | --------------------------------------------------- | -------------------------------------------------------------------- |
| FR-AUTH-01  | Password and PIN login                              | Implemented                                                          |
| FR-AUTH-02  | Argon2id hashing and PIN lockout                    | Implemented                                                          |
| FR-AUTH-03  | Opaque expiring/revocable sessions                  | Implemented                                                          |
| FR-AUTH-04  | One business and role per user                      | Implemented in schema and auth                                       |
| FR-AUTH-05  | Deactivate users, never delete                      | Implemented and trigger-enforced                                     |
| FR-CAT-01   | Categories with parent, sort, colour, image         | Implemented                                                          |
| FR-CAT-02   | Products with UGX price, tax, barcode, image/colour | Implemented                                                          |
| FR-CAT-03   | Product stock tracking flag                         | Implemented                                                          |
| FR-CAT-04   | Measures/sizes as separate products with family     | Implemented via product family                                       |
| FR-CAT-05   | Archive categories/products                         | Implemented and audited                                              |
| FR-CAT-06   | CSV product import                                  | Implemented with row-level errors                                    |
| FR-CAT-07   | Catalogue load and versioned delta                  | Implemented                                                          |
| FR-SES-01   | Open session with float and note                    | Implemented                                                          |
| FR-SES-02   | One open session per register                       | Database partial unique index                                        |
| FR-SES-03   | Orders/payments belong to a session                 | Schema and service enforcement                                       |
| FR-SES-04   | Close with cash count and difference                | Implemented                                                          |
| FR-SES-05   | Block close with open orders                        | Implemented                                                          |
| FR-SES-06   | Closed session immutable except notes               | Trigger-enforced                                                     |
| FR-SES-07   | Store closing report                                | JSONB report on session                                              |
| FR-ORD-01   | Direct sale without table/tab                       | Implemented in Sell flow                                             |
| FR-ORD-02   | Set tab and set table                               | Implemented                                                          |
| FR-ORD-03   | Add items, quantity, note, discount, barcode search | Implemented; scanner enters as keyboard input                        |
| FR-ORD-04   | Resume open orders from another device              | Open-order API and cached list                                       |
| FR-ORD-05   | Move, merge and split orders                        | Implemented                                                          |
| FR-ORD-06   | Human-readable unique receipt per business          | Counter plus unique index                                            |
| FR-ORD-07   | Void with reason and log                            | Implemented with manager approval; no separate sent-to-kitchen state |
| FR-ORD-08   | Cancel unpaid order with reason                     | Implemented                                                          |
| FR-ORD-09   | Order and line notes                                | Implemented                                                          |
| FR-ORD-10   | Tips                                                | Not implemented; marked later in requirements                        |
| FR-PAY-01   | Multiple payments per order                         | Implemented                                                          |
| FR-PAY-02   | Cash change as negative cash payment                | Implemented with `is_change`                                         |
| FR-PAY-03   | Mobile-money reference                              | Implemented when method requires it                                  |
| FR-PAY-04   | Paid only when payments equal total                 | Implemented server-side                                              |
| FR-PAY-05   | Payment methods per business/register               | Implemented                                                          |
| FR-PAY-06   | Partial payments keep order open                    | Implemented                                                          |
| FR-REF-01   | Refund as negative linked order                     | Implemented                                                          |
| FR-REF-02   | Refund only one original order                      | Implemented                                                          |
| FR-REF-03   | Refund quantity cap                                 | Implemented                                                          |
| FR-REF-04   | Manager/owner permission and reason                 | Implemented                                                          |
| FR-CASH-01  | Cash in/out with reason                             | Implemented                                                          |
| FR-CASH-02  | Entry tied to session and user                      | Schema and service                                                   |
| FR-CASH-03  | Included in expected cash                           | Implemented                                                          |
| FR-STK-01   | Base units ml/g/unit                                | Implemented                                                          |
| FR-STK-02   | Product recipes                                     | Implemented                                                          |
| FR-STK-03   | Deduct stock in payment transaction                 | Implemented                                                          |
| FR-STK-04   | Receipt, adjustment, wastage with reason            | Implemented, plus stock takes                                        |
| FR-STK-05   | Low-stock alerts                                    | Implemented flags and report                                         |
| FR-STK-06   | Refund returns or writes off stock                  | Implemented restock choice                                           |
| FR-REP-01   | End-of-day/session report                           | Implemented stored close report and sales report                     |
| FR-REP-02   | Sales by product/category/staff/hour/method         | Implemented                                                          |
| FR-REP-03   | Open tabs report                                    | Implemented                                                          |
| FR-REP-04   | Voids/refunds/discounts report                      | Implemented                                                          |
| FR-REP-05   | Stock levels and movement history                   | Implemented                                                          |
| FR-REP-06   | CSV export                                          | Implemented                                                          |
| FR-SET-01   | Business identity and receipt branding              | Stored and used in receipts; set by bootstrap, no full edit screen   |
| FR-SET-02   | Floors/tables list                                  | Simple table management; drag-and-drop editor not implemented        |
| FR-SET-03   | Tax rates                                           | Product tax rate in basis points; no separate tax-rate admin table   |
| FR-PRN-01   | Show/browser print receipt                          | Implemented; no separate share-as-text action                        |
| FR-PRN-02   | Route tickets to bar/kitchen printer                | Not implemented; marked later                                        |
| FR-PRN-03   | Drawer opens on cash sale                           | Implemented through local agent                                      |

### Non-functional requirements

| Requirement | Implementation                                      | Status                                                        |
| ----------- | --------------------------------------------------- | ------------------------------------------------------------- |
| NFR-PERF-01 | Fast local cart updates and server payment          | Designed for it; no formal benchmark yet                      |
| NFR-PERF-02 | About 5 registers and 2,000 orders/day              | Schema/indexes target it; no load test yet                    |
| NFR-REL-01  | No lost/duplicated sale after network failure       | Outbox, client UUIDs, idempotent sync, tests                  |
| NFR-REL-02  | Offline for a full shift                            | IndexedDB queue and shell cache; pilot endurance test pending |
| NFR-REL-03  | Daily backup and tested restore                     | Backup/restore scripts and runbooks; real host drill pending  |
| NFR-SEC-01  | HTTPS, hashed passwords, server permissions         | Caddy config, Argon2id, permission middleware                 |
| NFR-SEC-02  | Business isolation on every row/query               | `business_id`, composite keys, tenant-scoped services         |
| NFR-AUD-01  | Append-only sensitive-action log                    | Append-only `audit_log` and audit writes                      |
| NFR-USE-01  | Tablet-friendly, large controls, dark mode          | Dark theme and touch-oriented layout                          |
| NFR-USE-02  | 10-minute cashier training                          | Quick guide and simple Sell flow; formal timed test pending   |
| NFR-COMP-01 | Chrome/Brave/Edge/Firefox, Android/Linux/Windows    | Standard web stack; no formal device matrix test yet          |
| NFR-MNT-01  | Typed code, automated money/stock tests, migrations | Strict TypeScript, 134 tests, checksummed migrations          |
| NFR-DATA-01 | Financial records retained, no hard deletes         | Delete guards and archive/deactivate flows                    |
| NFR-LOC-01  | UGX, Africa/Kampala, English first                  | UGX and timezone implemented; UI strings not yet externalised |

### Business rules

| Rule                                                 | Where enforced                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| BR-01 Server computes totals                         | Order service recalculates from snapshots                            |
| BR-02 Paid only when payments equal total            | Payment settlement service                                           |
| BR-03 Change as negative cash payment                | Order settlement and database checks                                 |
| BR-04 No floating-point money                        | Shared money helpers, `bigint`, no float APIs                        |
| BR-05 One transaction for sale/payment/stock/receipt | Order service transaction                                            |
| BR-06 Re-sent order is idempotent                    | Client UUID and server lookup                                        |
| BR-07 Paid orders are immutable                      | Triggers and refund-only correction path                             |
| BR-08 Refund quantity cap                            | Refund service and tests                                             |
| BR-09 Closed session blocks new records              | Session service and triggers                                         |
| BR-10 One open session per register                  | Partial unique index and concurrency test                            |
| BR-11 Expected cash formula                          | Session service using cash-flagged payments                          |
| BR-12 Sensitive actions audited                      | `writeAudit` calls and append-only table                             |
| BR-13 Stock movements append-only                    | Triggers and movement service                                        |
| BR-14 Unique/gap-free receipt per business           | Counter and unique index in payment transaction                      |
| BR-15 Scoped reads/writes and permissions            | Tenant queries, composite FKs, middleware                            |
| BR-16 Discount limits                                | Cashier limit enforced; per-sale manager override is not implemented |
| BR-17 Deactivated records remain                     | Archive/deactivate flows and no hard deletes                         |

### Acceptance scenarios

AT-01 through AT-13 are covered by API tests and manual UI checks. The release checklist records the
manual re-run on the pilot deployment. The automated coverage includes cash change, split payments,
idempotent retries, open-tab close blocking, refunds, approved voids, cash in/out, cash difference,
recipe deduction, permission denial and cross-business not-found behaviour. AT-03's "two devices" case
is modelled through the same shared open-order API, not by a browser multi-device test.

## 13. Why the main decisions were made

- **Server-authoritative money** (BR-01): a tablet can be stale or modified; the server must be the
  only source of totals.
- **Integer money and shared helpers** (BR-04): avoids rounding drift in cash, tax, discounts and
  refunds.
- **Database constraints plus service checks** (BR-05, BR-07, BR-13, BR-15): the service gives good
  errors, while the database prevents bad states if a future code path forgets a rule.
- **Opaque sessions instead of JWTs** (ADR-015): logout and deactivation must take effect
  immediately, and a stolen database should not contain usable tokens.
- **Immutable paid orders and refund orders** (ADR-020): financial history stays auditable.
- **IndexedDB outbox instead of retrying in memory** (ADR-025): a reload or crash must not lose a
  paid sale.
- **Local print agent** (ADR-026): browsers cannot silently print ESC/POS or kick a drawer.
- **One VPS with Caddy and Compose** (ADR-027): the pilot needs a small, understandable deployment;
  high availability is not justified yet.
- **Bootstrap instead of production demo seed** (ADR-014, ADR-027): real installations must not
  contain known demo passwords or fake sales.

## 14. Known gaps and remaining work

These are real gaps, not hidden assumptions:

1. **M11 hardware sign-off**: physical ESC/POS printer, drawer, long-line wrapping, USB, cash/mobile
   money/refund drawer behaviour and stopped-agent fallback still need testing on the real model.
2. **M12 pilot**: deploy to the pilot server, install `age`, run a real encrypted backup and restore
   drill, train staff and run the one-week live pilot with daily reconciliation.
3. **Container runtime**: images and Compose configuration have not been built/run in this environment
   because Docker Compose is unavailable. CI validates the rendered configuration, but the real host
   must build and start it.
4. **Discount approval override**: over-limit discounts are rejected; there is no per-sale manager
   approval flow for a higher discount (BR-16 partial).
5. **Business settings editing**: identity fields are created by bootstrap and used on receipts, but
   there is no complete settings screen to edit them later (FR-SET-01 partial).
6. **Later features**: tips, kitchen/bar ticket routing, drag-and-drop floor editor, EFRIS, card
   terminals, automatic mobile-money integration, waiter handhelds and multi-branch remain out of
   scope for this version.
7. **Performance and device matrix**: no load test at 2,000 orders/day and no formal browser/tablet
   compatibility matrix has been recorded.
8. **String externalisation**: English text is inline, so the "strings externalised" part of
   NFR-LOC-01 is not complete.

## 15. Running and previewing locally

With a running PostgreSQL on `127.0.0.1:5433`:

```bash
export PATH=/home/kibenge/.nvm/versions/node/v24.21.0/bin:$PATH
SKIP_DOCKER=1 \
DATABASE_URL=postgresql://barpos@127.0.0.1:5433/barpos \
SESSION_SECRET=local-preview-session-secret-that-is-long-enough \
SEED_DEMO=1 \
pnpm dev
```

URLs:

- Web: `http://localhost:5173`
- API health: `http://127.0.0.1:3000/health`
- API readiness: `http://127.0.0.1:3000/ready`

Demo credentials:

| Role    | Username  | Password              | PIN    |
| ------- | --------- | --------------------- | ------ |
| Owner   | `owner`   | `barpos-dev-password` | `1234` |
| Manager | `manager` | `barpos-dev-password` | `1234` |
| Cashier | `cashier` | `barpos-dev-password` | `1234` |

These accounts are for local development only.

## 16. Key files

| Path                            | Purpose                                                   |
| ------------------------------- | --------------------------------------------------------- |
| `apps/api/src/server.ts`        | API startup, environment and graceful shutdown            |
| `apps/api/src/app.ts`           | Fastify plugins, routes and error handling                |
| `apps/api/src/auth/`            | Argon2id, tokens, permissions and auth service            |
| `apps/api/src/orders/`          | Order sync, payments, refunds, tabs and stock integration |
| `apps/api/src/sessions/`        | Session lifecycle, cash and closing reports               |
| `apps/api/src/reports/`         | Report queries and CSV formatting                         |
| `apps/api/src/stock/`           | Stock items, movements and recipes                        |
| `apps/api/src/bootstrap.ts`     | First business/owner/register bootstrap                   |
| `apps/api/src/bootstrap-cli.ts` | One-off deployment bootstrap command                      |
| `apps/web/src/offline.ts`       | Paid-sale outbox and retry/backoff                        |
| `apps/web/src/idb.ts`           | IndexedDB stores and helpers                              |
| `apps/web/public/sw.js`         | App-shell cache and update handshake                      |
| `apps/print-agent/src/`         | ESC/POS rendering, transports and routes                  |
| `packages/shared/src/money.ts`  | Integer UGX arithmetic                                    |
| `db/migrations/`                | Checksummed schema history                                |
| `db/seed/`                      | Guarded demo data                                         |
| `docker-compose.prod.yml`       | Pilot deployment stack                                    |
| `deploy/Caddyfile`              | HTTPS, static assets and API proxy                        |
| `deploy/scripts/`               | Backups, restore drill, backup monitor and health check   |
| `docs/adr/`                     | Architecture decisions 001-027                            |
| `docs/runbooks/`                | Deployment, backup, release, pilot and till guides        |

## 17. Summary

The repository implements the full application scope through M11 and the production/pilot operational
scope through M12. The code is structured so that money, tenancy, idempotency, auditability and
offline safety are enforced in shared code, services and the database rather than only in the UI.

The remaining work is not another application feature layer: it is proving the system on the real
host and real hardware, then running the one-week pilot and fixing whatever that exposes.
