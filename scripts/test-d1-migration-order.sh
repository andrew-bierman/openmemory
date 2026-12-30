#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

check() {
  local name=$1 want=$2 message=$3 output rc=0
  shift 3
  output=$(printf '%s\n' "$@" | bash check-d1-migration-order.sh 2>&1) || rc=$?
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

# Build a deterministic local migration fixture (0000..0009) outside /tmp.
case "${TMPDIR:-}" in
  ""|/tmp|/tmp/*) tmp_root="${HOME}/.cache/openmemory/tmp" ;;
  *) tmp_root="${TMPDIR}" ;;
esac
fixture_dir="${tmp_root}/d1-migration-order-test-$$"
mkdir -p "$fixture_dir"
trap 'rm -rf "$fixture_dir"' EXIT

for name in \
  0000_overconfident_sue_storm.sql \
  0001_oauth_provider_columns.sql \
  0002_jwks.sql \
  0003_workspaces.sql \
  0004_oauth_consent_lookup.sql \
  0005_oauth_grant_version.sql \
  0006_team_accounts.sql \
  0007_passwordless.sql \
  0008_send_budget.sql \
  0009_workspace_plan.sql; do
  : > "${fixture_dir}/${name}"
done

export DRIZZLE_DIR="$fixture_dir"

check none-pending 0 '' 'No migrations to apply!'
check fresh-db-all-pending 0 '' \
  '│ 0000_overconfident_sue_storm.sql │' \
  '│ 0001_oauth_provider_columns.sql │' \
  '│ 0002_jwks.sql │' \
  '│ 0003_workspaces.sql │' \
  '│ 0004_oauth_consent_lookup.sql │' \
  '│ 0005_oauth_grant_version.sql │' \
  '│ 0006_team_accounts.sql │' \
  '│ 0007_passwordless.sql │' \
  '│ 0008_send_budget.sql │' \
  '│ 0009_workspace_plan.sql │'
check contiguous-tail-pending 0 '' \
  '│ 0007_passwordless.sql │' \
  '│ 0008_send_budget.sql │' \
  '│ 0009_workspace_plan.sql │'
check latest-only-pending 0 '' '│ 0009_workspace_plan.sql │'
check future-migration-pending 0 '' '│ 0010_future_feature.sql │'
check diverged-0004-only 1 '0009_workspace_plan.sql is already recorded as applied while lower-numbered 0004_oauth_consent_lookup.sql is still pending' '│ 0004_oauth_consent_lookup.sql │'
check diverged-gap-0005-applied 1 '0005_oauth_grant_version.sql is already recorded as applied while lower-numbered 0004_oauth_consent_lookup.sql is still pending' \
  '│ 0004_oauth_consent_lookup.sql │' \
  '│ 0006_team_accounts.sql │' \
  '│ 0007_passwordless.sql │' \
  '│ 0008_send_budget.sql │' \
  '│ 0009_workspace_plan.sql │'
check diverged-0008-behind-0009 1 '0009_workspace_plan.sql is already recorded as applied while lower-numbered 0008_send_budget.sql is still pending' '│ 0008_send_budget.sql │'
check diverged-0000-behind-0001 1 '0001_oauth_provider_columns.sql is already recorded as applied while lower-numbered 0000_overconfident_sue_storm.sql is still pending' \
  '│ 0000_overconfident_sue_storm.sql │' \
  '│ 0002_jwks.sql │' \
  '│ 0003_workspaces.sql │' \
  '│ 0004_oauth_consent_lookup.sql │' \
  '│ 0005_oauth_grant_version.sql │' \
  '│ 0006_team_accounts.sql │' \
  '│ 0007_passwordless.sql │' \
  '│ 0008_send_budget.sql │' \
  '│ 0009_workspace_plan.sql │'

# Also verify against the live repo apps/api/drizzle directory.
unset DRIZZLE_DIR
check repo-none-pending 0 '' 'No migrations to apply!'
check repo-diverged-0004 1 'while lower-numbered 0004_oauth_consent_lookup.sql is still pending' '│ 0004_oauth_consent_lookup.sql │'
check repo-future-0099 0 '' '│ 0099_future_check.sql │'
