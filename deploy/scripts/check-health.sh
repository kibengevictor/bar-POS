#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-${HEALTHCHECK_BASE_URL:-}}"
if [[ -z "$BASE_URL" ]]; then
  echo "Usage: $0 https://pos.example.com" >&2
  exit 1
fi
BASE_URL="${BASE_URL%/}"

curl --fail --silent --show-error --max-time 10 "$BASE_URL/health"
echo
curl --fail --silent --show-error --max-time 10 "$BASE_URL/ready"
echo
STATUS="$(curl --silent --show-error --max-time 10 -o /dev/null -w '%{http_code}' "$BASE_URL/")"
if [[ "$STATUS" != "200" ]]; then
  echo "ERROR: web app returned HTTP $STATUS" >&2
  exit 1
fi
echo "Web app returned HTTP 200."
