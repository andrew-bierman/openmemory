#!/usr/bin/env bash
# Starts the local API dev server that the Playwright E2E suite runs against.
#
# Why a pinned Wrangler instead of apps/api's ~4.116: 4.116 treats a dropped
# connection between its dev proxy and the user worker as fatal. It prints an
# empty `✘ [ERROR]`, exits, and every later request fails with
# ERR_CONNECTION_REFUSED (cloudflare/workers-sdk#15203). Browsers abort
# in-flight requests whenever they navigate away, so the E2E suite trips this
# mid-run. Wrangler stopped exiting on a dropped internal connection in
# 4.129.1. apps/api keeps its pin because 4.117+ bundles Miniflare 5, which
# breaks the Miniflare option API the integration tests use; this script only
# changes which Wrangler runs the local E2E dev server.
#
# Why the log tail: Wrangler writes the cause of a fatal exit only to its debug
# log under ~/.config/.wrangler/logs, so a dead dev server reaches CI as an
# empty error plus a wall of ERR_CONNECTION_REFUSED.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/apps/api" || exit 1

WRANGLER_VERSION="4.151.2"
PERSIST_TO=".tmp/playwright-state-local"
PORT=54150

rm -rf "$PERSIST_TO"

bunx "wrangler@$WRANGLER_VERSION" d1 migrations apply openmemory-auth \
  --local --persist-to "$PERSIST_TO" || exit 1

bunx "wrangler@$WRANGLER_VERSION" dev test/fixtures/session-worker.js \
  --local --persist-to "$PERSIST_TO" --port "$PORT"
status=$?

if [ "$status" -ne 0 ]; then
  log_dir="${XDG_CONFIG_HOME:-$HOME/.config}/.wrangler/logs"
  newest="$(ls -t "$log_dir"/*.log 2>/dev/null | head -1)"
  if [ -n "$newest" ]; then
    echo "--- wrangler exited with status $status; tail of $newest ---"
    tail -n 60 "$newest"
  fi
fi

exit "$status"
