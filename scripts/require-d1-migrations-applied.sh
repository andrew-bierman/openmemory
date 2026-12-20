#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

pending="$(bun run --cwd apps/api wrangler d1 migrations list openmemory-auth --remote --config wrangler.jsonc)"
printf '%s\n' "$pending" | bash scripts/check-d1-no-pending.sh
