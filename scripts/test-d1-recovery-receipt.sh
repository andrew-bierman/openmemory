#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

check() {
  local name=$1 expected=$2 receipt=$3 status=0
  printf '%s' "$receipt" | bash check-d1-recovery-receipt.sh || status=1
  if [[ "$status" != "$expected" ]]; then
    printf 'FAIL %s (expected %s, got %s)\n' "$name" "$expected" "$status" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$name"
}

valid='{"bookmark":"00000001-00000002-00000003-00000000000000000000000000000004"}'
check valid 0 "$valid"
check empty 1 ''
check malformed 1 '{'
check missing 1 '{}'
check invalid 1 '{"bookmark":"unverified"}'
check duplicate 1 "$valid $valid"
