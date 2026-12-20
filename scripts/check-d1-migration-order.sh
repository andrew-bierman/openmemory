#!/usr/bin/env bash
set -euo pipefail

# Standard input is Wrangler's successful list of unapplied migrations.
# Rejects any pending migration whose numeric prefix is lower than the highest
# already-applied migration in the local Drizzle directory.
script_dir="$(cd "$(dirname "$0")" && pwd)"
drizzle_dir="${DRIZZLE_DIR:-${script_dir}/../apps/api/drizzle}"

if [ ! -d "$drizzle_dir" ]; then
  echo "Drizzle migrations directory not found: $drizzle_dir" >&2
  exit 1
fi

pending_input="$(cat)"
mapfile -t pending_files < <(
  printf '%s\n' "$pending_input" |
    grep -oE '[0-9]{4}_[A-Za-z0-9._-]+\.sql' |
    sort -u || true
)

if [ "${#pending_files[@]}" -eq 0 ]; then
  exit 0
fi

declare -A is_pending=()
for file in "${pending_files[@]}"; do
  is_pending["$file"]=1
done

max_applied_num=-1
max_applied_file=""

shopt -s nullglob
for path in "$drizzle_dir"/[0-9][0-9][0-9][0-9]_*.sql; do
  name="$(basename "$path")"
  if [ -z "${is_pending[$name]:-}" ]; then
    num=$((10#${name:0:4}))
    if [ "$num" -gt "$max_applied_num" ]; then
      max_applied_num=$num
      max_applied_file="$name"
    fi
  fi
done
shopt -u nullglob

if [ "$max_applied_num" -lt 0 ]; then
  exit 0
fi

for file in "${pending_files[@]}"; do
  pending_num=$((10#${file:0:4}))
  if [ "$pending_num" -lt "$max_applied_num" ]; then
    printf 'Out-of-order D1 migration state: %s is already recorded as applied while lower-numbered %s is still pending. Do not apply; repair migration history first.\n' \
      "$max_applied_file" "$file" >&2
    exit 1
  fi
done
