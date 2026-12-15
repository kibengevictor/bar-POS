#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CONFIG_FILE="${BACKUP_CONFIG_FILE:-/etc/barpos/backup.env}"

if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck source=/dev/null
  source "$CONFIG_FILE"
fi

: "${COMPOSE_ENV_FILE:?Set COMPOSE_ENV_FILE in $CONFIG_FILE}"
: "${AGE_IDENTITY_FILE:?Set AGE_IDENTITY_FILE in $CONFIG_FILE}"

BACKUP_FILE="${1:-}"
RESTORE_DB="${2:-barpos_restore}"

if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "Usage: $0 /path/to/barpos-YYYYMMDDTHHMMSSZ.dump.age [restore_database_name]" >&2
  exit 1
fi
if [[ ! -f "$AGE_IDENTITY_FILE" ]]; then
  echo "ERROR: age identity file not found: $AGE_IDENTITY_FILE" >&2
  exit 1
fi
if [[ ! "$RESTORE_DB" =~ ^[a-z][a-z0-9_]*_restore$ ]]; then
  echo "ERROR: restore target must end with _restore so production cannot be overwritten." >&2
  exit 1
fi
if [[ ! -f "$BACKUP_FILE.sha256" ]]; then
  echo "ERROR: checksum file not found: $BACKUP_FILE.sha256" >&2
  exit 1
fi
(cd "$(dirname "$BACKUP_FILE")" && sha256sum --check --status "$(basename "$BACKUP_FILE.sha256")")
echo "Checksum verified."

COMPOSE=(docker compose --env-file "$COMPOSE_ENV_FILE" -f "$REPO_ROOT/docker-compose.prod.yml")
DECRYPTED="$(mktemp)"
cleanup() {
  rm -f "$DECRYPTED"
}
trap cleanup EXIT

echo "Decrypting backup..."
age -d -i "$AGE_IDENTITY_FILE" -o "$DECRYPTED" "$BACKUP_FILE"

echo "Recreating restore database: $RESTORE_DB"
"${COMPOSE[@]}" exec -T db sh -c '
  psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS \"$1\";" >/dev/null
  psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE \"$1\";" >/dev/null
' sh "$RESTORE_DB"

echo "Restoring backup..."
"${COMPOSE[@]}" exec -T db sh -c '
  exec pg_restore -U "$POSTGRES_USER" -d "$1" --clean --if-exists --no-owner --no-acl --exit-on-error
' sh "$RESTORE_DB" <"$DECRYPTED"

MIGRATIONS="$("${COMPOSE[@]}" exec -T db sh -c '
  psql -U "$POSTGRES_USER" -d "$1" -tAc "SELECT count(*) FROM schema_migrations"
' sh "$RESTORE_DB" | tr -d '[:space:]')"

if [[ ! "$MIGRATIONS" =~ ^[0-9]+$ || "$MIGRATIONS" -eq 0 ]]; then
  echo "ERROR: restored database has no applied migrations." >&2
  exit 1
fi

echo "Restore verified in $RESTORE_DB ($MIGRATIONS migrations)."
echo "Production was not modified. Point the API at this database only after checking the data."
