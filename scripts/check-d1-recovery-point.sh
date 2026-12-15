#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

: "${CLOUDFLARE_API_TOKEN:?Cloudflare API token is required for the recovery check}"
: "${CLOUDFLARE_ACCOUNT_ID:?Cloudflare account ID is required for the recovery check}"

timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if ! bun run --cwd apps/api wrangler d1 time-travel info openmemory-auth \
     --config wrangler.jsonc --timestamp "$timestamp" --json 2>/dev/null |
     bash scripts/check-d1-recovery-receipt.sh; then
  echo 'Unable to verify a private D1 Time Travel recovery point. Migration blocked.' >&2
  exit 1
fi
printf 'Verified a private D1 Time Travel recovery point for %s.\n' "$timestamp"
