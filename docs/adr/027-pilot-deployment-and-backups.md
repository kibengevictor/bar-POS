# 027 - Pilot deployment on one Docker host with encrypted backups

- Status: Accepted
- Date: 2026-12-15
- Implements: [ADR-011](011-cloud-hosting.md)
- Requirement: NFR-REL-03, NFR-SEC-01, NFR-MNT-01, NFR-DATA-01

## Context

The pilot needs one managed deployment that a small operator can run without a platform team. The
application already has a checksummed migration runner, health endpoints and a single-business data
model. The remaining operational risks are public exposure of PostgreSQL or the API, TLS
configuration, irreversible schema changes, and losing sales data with no tested restore path.
The demo seed is deliberately disabled in production, so a new installation also needs a supported
way to create the first business and owner.

## Decision

- Build two images from the monorepo. The API image uses `pnpm deploy` to produce a self-contained
  runtime with `dist` files and packaged migrations. The web image builds the Vite app and serves it
  from Caddy.
- Run PostgreSQL, a one-shot migration service, the API and Caddy on one Docker Compose host. Only
  Caddy publishes ports 80 and 443. PostgreSQL and the API stay on the private Compose network.
- Caddy terminates TLS with automatic certificates, serves the SPA, proxies `/api`, `/health` and
  `/ready`, sets basic security headers and uses immutable caching for built assets.
- Run migrations as a separate service that must complete before the API starts. Apply them with the
  existing advisory lock and checksum history. Take a backup before each application update.
- Run the API as a non-root user with a read-only root filesystem, a writable `/tmp` tmpfs and
  `no-new-privileges`. Rotate Docker JSON logs at 10 MB with five files.
- Do not enable the demo seed in production. Add a one-off bootstrap CLI that validates the owner
  through the shared user schema, creates the first business, owner and register in one transaction,
  and refuses to run when any user already exists.
- Back up PostgreSQL with `pg_dump --format=custom`, encrypt with `age` before writing the archive,
  keep 30 daily and 12 monthly files, and copy them off the host. Backups exclude `.env.production`,
  TLS state and the age identity. The age identity stays off the backup server.
- Restore drills target a separately named `*_restore` database. The restore script refuses any other
  name so a drill cannot overwrite production.
- Monitor externally with `GET /health` and `GET /ready`; `/ready` checks the database and migration
  state. Alert on two consecutive failures.

## Consequences

- One host is a single point of failure and is acceptable only for the pilot. The same Compose files
  can move to a larger host without changing the application.
- TLS depends on correct DNS and reachable ports 80/443. Caddy stores certificates in named volumes
  that must survive container replacement.
- Backups are only useful if the age identity is available. Losing every copy of the identity makes
  the archives unrecoverable; losing the public recipient does not affect existing backups.
- The bootstrap command is run once by an operator. Adding later staff uses the owner-only user
  screen, so no bootstrap credentials remain in the production environment.
- A restore is a deliberate maintenance operation: verify into `barpos_restore`, then swap databases
  during a planned stop. There is no automatic failover.
