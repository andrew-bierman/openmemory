#!/usr/bin/env bash
set -eu
# Standard input is Wrangler's successful list of unapplied migrations.
pending=$(cat)
if grep -Fq '0004_oauth_consent_lookup.sql' <<< "$pending" &&
   ! grep -Fq '0006_team_accounts.sql' <<< "$pending"; then
  echo '0006_team_accounts is recorded applied while 0004_oauth_consent_lookup is still pending. Do not apply; follow docs/validation-2026-10-17.md.' >&2
  exit 1
fi
