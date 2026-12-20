#!/usr/bin/env bash
set -euo pipefail

# Standard input is Wrangler's successful list of unapplied remote migrations.
# Fails when any migration is still pending, so the Worker is never deployed
# ahead of the D1 schema it reads (see issue #156: /health/ready authSchema).
pending="$(grep -oE '[0-9]{4}_[A-Za-z0-9._-]+\.sql' | sort -u || true)"

if [ -n "$pending" ]; then
  {
    echo "Refusing to deploy: production D1 has unapplied migrations:"
    printf '  %s\n' $pending
    echo "Apply them through CI first (CI job 'D1 migrations (production)' or the Deploy API workflow)."
  } >&2
  exit 1
fi
