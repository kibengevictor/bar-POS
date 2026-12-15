# Backup and restore runbook

PostgreSQL is the source of truth. The backup script takes a logical `pg_dump`, encrypts it with
`age`, checksums the archive and applies retention. Backups do not include `.env.production`, Caddy
certificates, the age identity or uploaded files.

## Schedule and retention

- Daily at 02:17 server time via cron.
- 30 daily archives and 12 monthly archives on the host.
- Copy archives off the host every day.
- Run a restore drill monthly and before the pilot go-live.
- Take an extra manual backup before every application update and before any data correction.

Each archive has a `.sha256` file. An archive without its checksum is treated as suspect.
Run `deploy/scripts/check-backups.sh` after the backup window; it exits nonzero when the newest
archive is older than `BACKUP_MAX_AGE_HOURS` (26 by default), is missing a checksum or fails the
checksum check.

## Manual backup

```bash
sudo /opt/barpos/deploy/scripts/backup-db.sh
sudo ls -lh /var/backups/barpos/daily | tail
sudo tail -n 20 /var/log/barpos-backup.log
```

The script fails if `pg_dump` fails, produces an empty file, or `age` is missing. It never leaves the
unencrypted dump behind. The monthly copy is made on the first backup of each month.

## Restore drill

Restores always target a database name ending in `_restore`. The script refuses other names.

1. Fetch an archive and its checksum from off-site storage.
2. Copy the age identity to the server at a protected path for the drill, or run the restore from
   the admin machine if it can reach the database safely. Remove the identity from the server after
   the drill unless it is needed for ongoing restores.
3. Run:

```bash
export BACKUP_CONFIG_FILE=/etc/barpos/backup.env
sudo /opt/barpos/deploy/scripts/restore-db.sh \
  /var/backups/barpos/daily/barpos-YYYYMMDDTHHMMSSZ.dump.age \
  barpos_restore
```

4. The script verifies the checksum, recreates `barpos_restore`, restores with `--exit-on-error` and
   checks that `schema_migrations` is not empty.
5. Inspect the restored data with read-only queries, for example recent orders, payments, sessions
   and users. Do not point the live API at `barpos_restore` during the drill.
6. Drop the drill database when finished:

```bash
export COMPOSE='docker compose --env-file /opt/barpos/.env.production -f /opt/barpos/docker-compose.prod.yml'
$COMPOSE exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS barpos_restore;"'
```

Record the archive name, timestamp, row checks and any differences in the pilot log.

## Disaster restore after verification

Only do this during a planned stop, and only after the archive restored cleanly into
`barpos_restore`.

```bash
export COMPOSE='docker compose --env-file /opt/barpos/.env.production -f /opt/barpos/docker-compose.prod.yml'
$COMPOSE stop api web
$COMPOSE exec -T db sh -c '
  psql -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE barpos RENAME TO barpos_old;"
  psql -U "$POSTGRES_USER" -d postgres -c "ALTER DATABASE barpos_restore RENAME TO barpos;"
'
$COMPOSE up -d api web
deploy/scripts/check-health.sh https://<site-name>
```

Keep `barpos_old` until the owner has checked the day's sales and the next backup succeeds, then drop
it explicitly. If the restore is wrong, stop the API and rename the databases back.

## Failure handling

- Backup fails or archive is empty: fix immediately and take a fresh backup before trading.
- Checksum mismatch: do not restore that archive; try the previous daily or monthly archive.
- Age identity lost: archives cannot be decrypted. Escalate; do not delete archives.
- Restore fails midway: the target is `barpos_restore` only. Fix the cause and rerun; production is
  untouched.
- Disk nearly full: copy archives off-site, then remove old files only after confirming the off-site
  copy. The retention job already keeps 30 daily and 12 monthly files.
