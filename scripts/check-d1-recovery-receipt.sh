#!/usr/bin/env bash
set -eu
# Wrangler returns one JSON object with a bookmark for the requested timestamp.
jq -es '
  length == 1 and
  (.[0].bookmark | strings | test("^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$"))
' >/dev/null 2>&1
