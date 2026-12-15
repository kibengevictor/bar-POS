# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses semantic versions.

## [Unreleased]

### Added

- `002_schema_hardening.sql`: `business_id` on `order_lines` and `recipe_items`, composite
  tenant-aware foreign keys, `register_payment_methods`, state/value checks, unique confirmed
  payment references per business, and delete guards for financial rows.
- Typed Kysely `Database` schema for every current table, with safe `int8` parsing for money.
- Guarded, idempotent demo seed covering the demo business, users, payment methods, register,
  tables, categories, products, stock items, recipes and opening stock.
- `pnpm db:seed`, `SEED_DEMO=1` support in `pnpm dev`, and constraint/seed tests.
- `003_auth_sessions.sql`: revocable opaque bearer sessions, persisted PIN failure counts and
  lockout windows, and a delete guard on users.
- Argon2id password/PIN hashing, username/password and PIN login, lockout after
  `PIN_MAX_ATTEMPTS`, token expiry and logout revocation.
- Server-side permission middleware with owner/manager/cashier inheritance, plus owner-only user
  create, list, read and update endpoints (deactivation instead of deletion).
- Shared auth/user Zod schemas, auth error codes, role-matrix tests and real-PostgreSQL auth tests.
- `004_catalog_version.sql`: a per-business `catalog_versions` row, `catalog_version` on categories,
  products, payment methods and tables, version-bump triggers, catalogue delete guards, a single-cash-method
  constraint and the cash-requires-no-reference check.
- Versioned catalogue API: `GET /api/v1/catalog?since=<version>` plus create/update endpoints for
  categories, products, payment methods and tables, with manager/owner `catalog:manage`.
- CSV product import at `POST /api/v1/products/import` with strict whole-UGX parsing, case-insensitive
  category matching, row-level errors and manager/owner `catalog:import`.
- Shared catalogue Zod schemas, response types, error codes and catalogue API tests covering
  permissions, deltas, tenant isolation, archiving, duplicate barcodes, payment-method rules and
  CSV imports.
- `apps/web`: a Vite + React + TanStack Query back office for signing in and managing categories,
  products, CSV imports, payment methods and tables, with manager/owner editing and cashier read-only
  access.
- `005_session_reports.sql`: a JSONB closing report on sessions, open-session enforcement for cash
  movements, and immutability guards for closed sessions.
- Session and cash API: register listing, open session with counter-based numbers, current session,
  close preview, close with stored report, report retrieval and idempotent cash in/out.
- Shared session/cash Zod schemas and report types, with expected-cash, open-order, tenant,
  idempotency, concurrency and report tests against real PostgreSQL.
- A register/cash screen in the back office for opening shifts, recording cash movements, previewing
  and closing with a counted drawer, and viewing the stored reconciliation report.
- ADR-018 documenting session cash reconciliation and stored closing reports.
- Order sync API at `POST /api/v1/orders/sync`, with open-order listing, order detail, and cancellation;
  server-side line snapshots, discount limits, split payments, cash change, receipt numbers and
  stock deduction in the payment transaction.
- Shared order/payment Zod schemas, summaries, error codes and API tests covering partial payments,
  overpaid cash change, idempotent retries, version conflicts, references, discounts, cancellation,
  stock movements and session-close integration.
- A **Sell** screen with a product grid, table/tab cart, line quantities and discounts, split payment
  dialog, change preview and receipt view, plus open-order resume/cancel from the current session.
- ADR-019 documenting order sync and payment settlement.
- Refund API: `GET /orders/lookup` and manager-only `POST /orders/:id/refund`, creating negative paid
  refund orders with their own receipts, linked refunded lines, negative payments, optional stock
  returns, audit events and idempotent retries.
- A manager **Refunds** screen for receipt lookup, per-line refund quantities, restock choices,
  reason and refund payment/reference capture, with a printable refund receipt.
- Shared refund/lookup Zod schemas, `refunded_qty` on order lines, and refund error codes.
- A paid-sale outbox for network failures, local `L-` receipts, automatic and manual sync, status
  and retry display, and replacement with the official receipt after sync.
- Cached user, catalogue, register and session data for offline reloads, plus a production
  app-shell service worker.
- 80 mm browser print styling and receipt branding from catalogue settings.
- ADR-020 (refund orders) and ADR-021 (offline outbox and shell cache).

- Manager/owner tab operations: move an open order, merge two unpaid tabs in the same session, and
  split line quantities into a new open order, all transactional, version-checked and audited.
- Cashier line voids with a reason and manager PIN approval, plus direct manager/owner voids; the
  line is soft-voided, totals are recalculated and the approver is recorded.
- Shared move, merge, split and void Zod schemas, result types, error codes and real-PostgreSQL tests
  for permissions, totals, idempotent splits, merged source cancellation and approval failures.
- Management report API and CSV exports for sales (day/product/category/staff/hour/payment method),
  open tabs, stock levels and variance, voids/refunds/discounts, and audit events.
- A manager/owner **Reports** screen with date range, report tabs, audit action filter and CSV
  download using the current bearer token.
- Shared report query schemas and response types, report service queries, CSV formatting and API
  tests covering totals, permissions, filters, validation and CSV headers.
- Manager/owner stock API: create, update and list stock items; receipt, signed adjustment, wastage
  and stock-take movements; movement history; and atomic per-product recipe replacement.
- Idempotent stock movements by optional client UUID, exact three-decimal quantity handling, low-stock
  and negative-stock flags, and audit events for stock items, movements and recipes.
- A manager/owner **Stock and recipes** screen for opening stock, receiving, adjustments, wastage,
  stock takes, low-stock indicators, movement history and recipe editing.
- Shared stock and recipe Zod schemas/types, unit tests and real-PostgreSQL API tests covering
  permissions, balances, stock-take variance, retries, recipes, sale deduction and refund returns.
- ADR-022 (tab operations and approved voids), ADR-023 (management reports and CSV) and ADR-024
  (stock items, recipes and movements).
- IndexedDB offline database (`barpos-offline`) for the paid-sale outbox, local-to-official receipt
  mappings, archived sync problems and a mirror of cached user, catalogue, register, session and open
  order data, with migration from the earlier `localStorage` outbox.
- Sequential outbox replay with exponential backoff for transient server errors, automatic sync on
  reconnect and every 30 seconds, and a manager/owner sync-problems list with retry and documented
  archive actions. Cashiers can see problems but only managers and owners can resolve them.
- Global online/offline and queue/sync-problem indicator in the topbar, a **Reload data** action,
  and an explicit **Reload update** prompt for waiting service workers without automatic mid-sale
  reloads.
- Session safety guards: opening and closing require connectivity and closure is blocked while the
  outbox has unsent or failed sales. Open orders are cached locally for offline display.
- Web offline tests using fake IndexedDB for network loss, ordered sync, receipt mapping, retry
  backoff, rejected-sale review and migration from the M6 `localStorage` outbox.
- Local `@barpos/print-agent` service for ESC/POS receipts and cash-drawer kicks, with file-device and
  TCP `9100` transports, origin allow-listing, optional bearer tokens and serialized printing.
- Shared receipt, drawer, health and error schemas, plus an agent receipt renderer for business
  details, receipt metadata, lines, totals, payments, refund information and cut/drawer commands.
- Local printer settings in **Register and cash**, including connection/test/drawer checks, optional
  automatic sale printing, manual **Print to printer** actions on sale and refund receipts, and
  drawer opening only after cash sales.
- Shared and web tests for print-job building, ESC/POS output, agent routes, authentication, CORS,
  printer availability and local settings.
- ADR-026 (local ESC/POS print agent and cash drawer).
- ADR-025 (IndexedDB offline queue, sync recovery and service-worker update prompt), superseding the
  `localStorage` transport in ADR-021.
- Production Docker packaging: a self-contained API image from `pnpm deploy`, a Caddy web image and
  `docker-compose.prod.yml` with a one-shot migration service, private database/API networking,
  HTTPS, health checks and rotated logs.
- Idempotent one-off pilot bootstrap CLI that creates the first business, owner and register without
  the demo seed and refuses to run when users already exist, with real-PostgreSQL tests.
- `age`-encrypted PostgreSQL backups with checksums, 30 daily and 12 monthly archives, a safe
  `*_restore` drill script, backup freshness monitoring and an external health-check script.
- Deployment, backup/restore, release and one-week pilot runbooks, a printable till quick guide
  a pilot log template and a backup freshness check, plus ADR-027.

### Changed

- API routes now use the `/api/v1` base path for auth, current-user and user management.
- CI now verifies migration status and loads the demo seed.
- README, ADR index and documentation cover the M1 schema rules and demo credentials, with new
  ADR-013 (tenant composite keys) and ADR-014 (demo seed).
- Added ADR-015 (opaque revocable sessions, Argon2id and PIN lockout).
- `pnpm dev` now starts both the API and the Vite back office; the web app proxies `/api` to the API.
- Added ADR-016 (versioned catalogue delta sync) and ADR-017 (CSV import semantics).
- README now documents the M3 catalogue routes, CSV columns, back-office URL and versioning rules.
- README now covers the M4 session/cash routes, expected-cash formula, close rules and report
  behaviour; the back office navigation includes the register and cash screen.
- README now documents M5 order/payment routes, the Sell screen, receipt and stock rules, and the
  new orders module; the back office navigation includes Sell.
- README now documents M6 refunds, browser receipt printing, offline selling and the outbox, and
  the new Refunds screen; the UI also caches data for offline reloads.
- ESLint now recognizes service-worker globals in `apps/web/public/sw.js`.
- README now documents M7 tab operations/voids and M8 management reports; the back office navigation
  includes Reports. M7 and M8 require no schema migration.
- README now documents M9 stock items, recipes, movements, stock takes and low-stock behaviour; the
  back office navigation includes Stock and recipes. M9 requires no schema migration.
- README now documents M10 IndexedDB storage, outbox retry/backoff, receipt mapping, sync problems,
  service-worker update prompts and session close guards. M10 requires no schema migration.
- README now documents M11 local print-agent setup, ESC/POS transports, printer settings, automatic
  printing and cash-drawer behaviour. M11 requires no schema migration.
- README now documents M12 production Docker packaging, the Caddy entry point, pilot bootstrap,
  encrypted backups and the deployment runbooks. M12 requires no schema migration.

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
