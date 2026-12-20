#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${GITHUB_ACTIONS:-}" != "true" ] && [ "${OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION:-}" != "1" ]; then
  echo "Refusing to apply remote production D1 migrations outside GitHub Actions." >&2
  echo "Set OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION=1 only for an explicit break-glass manual run." >&2
  exit 1
fi

: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is required to apply remote D1 migrations}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required to apply remote D1 migrations}"

bun scripts/check-drizzle-migrations.ts

pending="$(bun run --cwd apps/api wrangler d1 migrations list openmemory-auth --remote --config wrangler.jsonc)"
printf '%s\n' "$pending" | bash scripts/check-d1-migration-order.sh

bash scripts/check-d1-recovery-point.sh

bun run --cwd apps/api wrangler d1 migrations apply openmemory-auth --remote --config wrangler.jsonc
