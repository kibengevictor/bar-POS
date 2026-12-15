#!/usr/bin/env bash
set -euo pipefail

CONFIG_FILE="${BACKUP_CONFIG_FILE:-/etc/barpos/backup.env}"
if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck source=/dev/null
  source "$CONFIG_FILE"
fi

: "${BACKUP_DIR:?Set BACKUP_DIR in $CONFIG_FILE}"
MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-26}"
DAILY_DIR="$BACKUP_DIR/daily"

if [[ ! -d "$DAILY_DIR" ]]; then
  echo "ERROR: backup directory not found: $DAILY_DIR" >&2
  exit 1
fi

LATEST="$(find "$DAILY_DIR" -type f -name 'barpos-*.dump.age' -printf '%T@ %p\n' | sort -nr | head -n 1 | cut -d' ' -f2-)"
if [[ -z "$LATEST" ]]; then
  echo "ERROR: no encrypted daily backups found in $DAILY_DIR" >&2
  exit 1
fi
if [[ ! -s "$LATEST" ]]; then
  echo "ERROR: latest backup is empty: $LATEST" >&2
  exit 1
fi
if [[ ! -f "$LATEST.sha256" ]]; then
  echo "ERROR: latest backup has no checksum file: $LATEST.sha256" >&2
  exit 1
fi
if ! (cd "$DAILY_DIR" && sha256sum --check --status "$(basename "$LATEST.sha256")"); then
  echo "ERROR: latest backup checksum does not match: $LATEST" >&2
  exit 1
fi

MODIFIED="$(stat -c %Y "$LATEST")"
NOW="$(date +%s)"
AGE_SECONDS=$((NOW - MODIFIED))
MAX_AGE_SECONDS=$((MAX_AGE_HOURS * 3600))
if ((AGE_SECONDS > MAX_AGE_SECONDS)); then
  echo "ERROR: latest backup is older than ${MAX_AGE_HOURS}h: $LATEST" >&2
  exit 1
fi

echo "OK: latest backup is $((AGE_SECONDS / 60)) minutes old: $LATEST"
