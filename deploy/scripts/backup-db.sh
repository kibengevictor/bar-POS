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
: "${BACKUP_DIR:?Set BACKUP_DIR in $CONFIG_FILE}"
: "${AGE_RECIPIENT:?Set AGE_RECIPIENT in $CONFIG_FILE}"

COMPOSE=(docker compose --env-file "$COMPOSE_ENV_FILE" -f "$REPO_ROOT/docker-compose.prod.yml")
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DAILY_DIR="$BACKUP_DIR/daily"
MONTHLY_DIR="$BACKUP_DIR/monthly"
BASE_NAME="barpos-$TIMESTAMP.dump.age"

umask 077
mkdir -p "$DAILY_DIR" "$MONTHLY_DIR"

DAILY_FILE="$DAILY_DIR/$BASE_NAME"
DAILY_TMP="$DAILY_DIR/.$BASE_NAME.tmp"
DUMP_TMP="$(mktemp "$BACKUP_DIR/.barpos-dump.XXXXXXXXXX")"
cleanup() {
  rm -f "$DUMP_TMP" "$DAILY_TMP"
}
trap cleanup EXIT

if ! command -v age >/dev/null 2>&1; then
  echo "ERROR: age is required. Install it before running backups." >&2
  exit 1
fi

echo "Dumping PostgreSQL to a temporary file..."
if ! "${COMPOSE[@]}" exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl' >"$DUMP_TMP"; then
  echo "ERROR: pg_dump failed. The backup was not created." >&2
  exit 1
fi
if [[ ! -s "$DUMP_TMP" ]]; then
  echo "ERROR: pg_dump produced an empty file." >&2
  exit 1
fi

age -r "$AGE_RECIPIENT" -o "$DAILY_TMP" "$DUMP_TMP"
mv "$DAILY_TMP" "$DAILY_FILE"
(cd "$DAILY_DIR" && sha256sum "$BASE_NAME") >"$DAILY_FILE.sha256"

if ! compgen -G "$MONTHLY_DIR/barpos-${TIMESTAMP:0:6}*.dump.age" >/dev/null; then
  cp "$DAILY_FILE" "$MONTHLY_DIR/$BASE_NAME"
  (cd "$MONTHLY_DIR" && sha256sum "$BASE_NAME") >"$MONTHLY_DIR/$BASE_NAME.sha256"
fi

find "$DAILY_DIR" -type f \( -name 'barpos-*.dump.age' -o -name 'barpos-*.dump.age.sha256' \) -mtime +30 -delete
find "$MONTHLY_DIR" -type f \( -name 'barpos-*.dump.age' -o -name 'barpos-*.dump.age.sha256' \) -mtime +366 -delete

echo "Backup created: $DAILY_FILE"
echo "Retention: 30 daily archives, 12 monthly archives."
