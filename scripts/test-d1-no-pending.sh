#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

check() {
  local name=$1 want=$2 message=$3 output rc=0
  shift 3
  output=$(printf '%s\n' "$@" | bash check-d1-no-pending.sh 2>&1) || rc=$?
  if [ "$rc" -ne "$want" ]; then
    printf '%s: expected %s, got %s (%s)\n' "$name" "$want" "$rc" "$output" >&2
    exit 1
  fi
  # A matching exit code is not enough: any script crash also exits 1.
  if [[ "$output" != *"$message"* ]] || [[ -z "$message" && -n "$output" ]]; then
    printf '%s: expected message "%s", got "%s"\n' "$name" "$message" "$output" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$name"
}

check none-pending 0 '' 'No migrations to apply!'
check empty-output 0 '' ''
# Exact shape Wrangler 4 printed for production while issue #156 was open.
check workspace-plan-pending 1 '  0009_workspace_plan.sql' \
  'Resource location: remote ' \
  'Migrations to be applied:' \
  '┌─────────────────────────┐' \
  '│ Name                    │' \
  '├─────────────────────────┤' \
  '│ 0009_workspace_plan.sql │' \
  '└─────────────────────────┘'
check several-pending 1 $'  0008_send_budget.sql
  0009_workspace_plan.sql' \
  '│ 0008_send_budget.sql │' \
  '│ 0009_workspace_plan.sql │'
