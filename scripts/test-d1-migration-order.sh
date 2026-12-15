#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
check() {
  local name=$1 want=$2 output rc=0
  shift 2
  output=$(printf '%s\n' "$@" | bash check-d1-migration-order.sh 2>&1) || rc=$?
  if [ "$rc" -ne "$want" ]; then
    printf '%s: expected %s, got %s (%s)\n' "$name" "$want" "$rc" "$output" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$name"
}
check both-pending 0 '│ 0004_oauth_consent_lookup.sql │' '│ 0006_team_accounts.sql │'
check diverged-0004-only 1 '│ 0004_oauth_consent_lookup.sql │'
check normal-0006-only 0 '│ 0006_team_accounts.sql │'
check neither-pending 0 '│ 0007_oauth_grant_generation.sql │'
check none-pending 0 'No migrations to apply!'
