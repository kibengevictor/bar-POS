# Pilot deployment runbook

This runbook deploys the pilot to one Linux server with Docker Compose. It follows ADR-027. The
database and API are never published directly; Caddy is the only public entry point.

## 1. Prerequisites

- Ubuntu 24.04 LTS server with at least 2 vCPU, 2 GB RAM and 20 GB free disk.
- Docker Engine and the Compose v2 plugin. The deploy user can run `docker compose` without sudo.
- A DNS `A` record pointing the site name, for example `pos.example.com`, at the server.
- Inbound TCP 80 and 443 open. Do not open the PostgreSQL port.
- Install `age` on the server for backups. Keep the age private identity off the server.
- The repository checked out at `/opt/barpos`.

## 2. Create the production environment

```bash
cd /opt/barpos
cp .env.production.example .env.production
chmod 600 .env.production
```

Edit `.env.production`:

- Set `SITE_ADDRESS` to the DNS name.
- Set a long random `POSTGRES_PASSWORD` and use the same password inside `DATABASE_URL`. Keep the
  password URL-safe or percent-encode it.
- Generate `SESSION_SECRET` with `openssl rand -base64 48`.
- Set `CORS_ORIGIN=https://<site-name>`.
- Leave `NODE_ENV=production`. Do not add `SEED_DEMO` or `ALLOW_DEMO_SEED`.

The Compose file reads `.env.production` both as container environment and, with
`--env-file .env.production`, for Compose interpolation. Always pass `--env-file`.

```bash
export COMPOSE='docker compose --env-file .env.production -f docker-compose.prod.yml'
```

## 3. Build and start

```bash
$COMPOSE build
$COMPOSE up -d db
$COMPOSE up migrate
$COMPOSE up -d api web
$COMPOSE ps
```

`migrate` must exit with status 0 before the API starts. Check the API and Caddy logs:

```bash
$COMPOSE logs --tail=100 migrate api web
curl -fsS https://<site-name>/health
curl -fsS https://<site-name>/ready
```

Wait for Caddy to obtain the certificate if the site does not answer immediately.

## 4. Create the first business and owner

The production database is intentionally empty. Run the bootstrap command once. Replace the values;
use a unique owner password of at least 12 characters and an optional 4-6 digit PIN.

```bash
$COMPOSE run --rm --no-deps \
  -e BOOTSTRAP_BUSINESS_NAME='Pilot Bar' \
  -e BOOTSTRAP_BUSINESS_ADDRESS='Kampala' \
  -e BOOTSTRAP_BUSINESS_PHONE='+256...' \
  -e BOOTSTRAP_BUSINESS_TIN='...' \
  -e BOOTSTRAP_OWNER_NAME='Owner Name' \
  -e BOOTSTRAP_OWNER_USERNAME='owner' \
  -e BOOTSTRAP_OWNER_PASSWORD='replace-with-a-unique-password' \
  -e BOOTSTRAP_OWNER_PIN='1234' \
  -e BOOTSTRAP_REGISTER_NAME='Main register' \
  migrate node dist/bootstrap-cli.js
```

The command prints the business, owner and register ids. It refuses to run if any user already
exists. Do not put `BOOTSTRAP_*` values in `.env.production`.

Sign in at `https://<site-name>` as the owner, then:

1. Create the real manager and cashier accounts and test password and PIN login.
2. Create payment methods and make cash available on the register.
3. Add categories, products and any stock items and recipes.
4. Open a shift and take a small cash sale. Confirm the receipt and drawer behaviour in the M11
   hardware checklist.
5. Add a second register only if the pilot has one.

The bootstrap owner can manage users but there is no settings screen for business details after
creation. Enter the receipt name, address, phone and TIN correctly during bootstrap.

## 5. Install backups

On a trusted admin machine, create the age identity and keep it offline:

```bash
age-keygen -o age-identity.txt
```

Copy only the printed public key to the server as `AGE_RECIPIENT`. Install the example config,
then edit it to set `COMPOSE_ENV_FILE`, `BACKUP_DIR` and `AGE_RECIPIENT`:

```bash
sudo install -d -m 700 /etc/barpos /var/backups/barpos
sudo install -m 600 deploy/backup.env.example /etc/barpos/backup.env
sudoedit /etc/barpos/backup.env
```

Run a manual backup:

```bash
sudo /opt/barpos/deploy/scripts/backup-db.sh
sudo ls -lh /var/backups/barpos/daily
```

Add a daily job to root's crontab with `sudo crontab -e` and keep the output for failures:

```cron
17 2 * * * /opt/barpos/deploy/scripts/backup-db.sh >> /var/log/barpos-backup.log 2>&1
47 3 * * * /opt/barpos/deploy/scripts/check-backups.sh >> /var/log/barpos-backup.log 2>&1
```

Copy `/var/backups/barpos` off the server daily, for example with `rclone` or `restic`. A backup that
exists only on the server does not protect against disk or host loss. Follow
[backup-restore.md](backup-restore.md) for restore drills and the disaster procedure.

## 6. Health checks and monitoring

- External monitor: `https://<site-name>/health` every minute.
- Readiness monitor: `https://<site-name>/ready` every five minutes.
- Alert after two consecutive failures. `/ready` returns 503 when PostgreSQL is unreachable or
  migrations are not current.
- Run `deploy/scripts/check-health.sh https://<site-name>` after changes.
- Run `deploy/scripts/check-backups.sh` after the backup window and alert on failure. It checks the
  latest archive, checksum sidecar and age.
- Check disk space, certificate expiry, container restarts and the backup log weekly.

Do not publish ports 3000 or 5432. Do not expose the local print agent to the internet.

## 7. Update procedure

Complete [release-checklist.md](release-checklist.md) before starting. Take the backup first.

```bash
cd /opt/barpos
sudo deploy/scripts/backup-db.sh
git pull --ff-only
export COMPOSE='docker compose --env-file .env.production -f docker-compose.prod.yml'
$COMPOSE build
$COMPOSE up -d
$COMPOSE ps
deploy/scripts/check-health.sh https://<site-name>
```

The migration service runs before the new API starts. If migration fails, the API is not recreated.
Read `$COMPOSE logs migrate` and restore the previous image only after taking another backup.

## 8. Rollback

- Application code: check out the last known-good commit, `$COMPOSE build`, then `$COMPOSE up -d`.
- Failed schema migration: do not edit applied migrations. Restore the pre-update backup into a
  `*_restore` database, verify it, then follow the disaster swap in the backup runbook.
- Hardware or network failure: the browser print fallback remains available. A missing print agent
  must not block sales.
