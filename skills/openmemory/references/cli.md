# OpenMemory CLI (`@openmemory/cli`)

Use the CLI when MCP tools are unavailable or when working from a shell, script, or CI environment. Every command accepts `--url <origin>`, `--sandbox <id>`, `--json` (machine-readable output), and `--help`.

## Sign in and status

```sh
openmemory login            # device-code login (works over SSH)
openmemory login --browser  # local browser callback
openmemory status           # verify saved credentials or OPENMEMORY_ACCESS_TOKEN
openmemory logout
```

In local dev, set `OPENMEMORY_URL=http://127.0.0.1:54150` or pass `--url`. Set `OPENMEMORY_SANDBOX=<12-char-id>` or pass `--sandbox` to target an isolated sandbox across data commands.

## Recall, context, profile, remember, update, forget

```sh
# Recall relevant memories (prints [id] for use with show, update, forget)
openmemory recall "Acme API deployment" --limit 8 --explain
openmemory recall "Acme API" --tag acme --lens work --hop-depth 3 --decay act_r --half-life 60
openmemory recall "Acme API" --as-of 2026-01-31T00:00:00Z --include-historical

# Assemble profile + recalled memories ready for prompt injection
openmemory context "Acme API deployment" --limit 8 --lens work
openmemory profile --lens work --as-of 2026-06-01

# Store one durable memory ("-" reads content from stdin)
openmemory remember "As of 2026-12, Acme API deploys from main." --type decision --tag acme
printf '%s\n' "Prefer Bun over Node in this repo." | openmemory remember - --type preference

# Browse, inspect, and evolve memories
openmemory list --status active --lens work --sort updated --limit 25
openmemory show <id>
openmemory history <id> --limit 50
openmemory update <id> "Updated rollout procedure" --rel updates --valid-from 2026-07-01

# Reinforce MemRL retrieval utility or forget one or many memories
openmemory reinforce <id> --helpful
openmemory forget <id> --reason "Replaced by new deploy flow"
openmemory forget <id1> <id2> --reason "Batch cleanup"   # atomic safety snapshot
printf '%s\n' mem_1 mem_2 | openmemory forget - --reason "Stale notes"
```

`openmemory remember` flags: `--type` (`fact`, `preference`, `decision`, `episode`, `insight`, `profile`, `procedure`), `--tag <tag>` (repeatable), `--confidence <0-1>`, `--importance <0-1>`, `--valid-from <date>`, `--valid-until <date>`.

## Graph, lenses, snapshots, sandboxes, export, and repair

```sh
# Graph inspection and explicit linking
openmemory neighbors <id> --limit 25 --rel depends_on
openmemory link <src-id> <dst-id> --rel supports --weight 0.9
openmemory stats

# Lens management
openmemory lens list
openmemory lens create work --name "Work" --match any --include-tag work --exclude-tag personal
openmemory lens assign work --include <id1> --exclude <id2>
openmemory lens delete work

# Safety snapshots, isolated sandboxes, export, and vector index repair
openmemory snapshot list
openmemory snapshot create --label "before-migration"
openmemory snapshot restore <snap-id> --confirm-tenant <tenant-id> --mode replace --preview
openmemory snapshot delete <snap-id>

openmemory sandbox list
openmemory sandbox create "experiment-v2"
openmemory recall "architecture" --sandbox <sandbox-id>
openmemory sandbox promote <sandbox-id> --preview
openmemory sandbox delete <sandbox-id>

openmemory export --out backup.json
openmemory export --profile gemini --out gemini-export.zip
openmemory repair
```

## Bulk ingest, backfill, and dreaming

```sh
openmemory ingest notes.md --tag docs
openmemory collect --out ~/.cache/openmemory-backfill/digests
openmemory backfill --out review.jsonl
openmemory backfill --from review.jsonl --yes
openmemory dream analyze --lens work
openmemory dream apply <run-id>
openmemory dream revert <run-id>
```

### Import chat history

Request a data export from ChatGPT or Claude, unzip it, then pass its `conversations.json` or the unzipped directory:

```sh
openmemory ingest ~/Downloads/chatgpt-export/conversations.json --dry-run
openmemory ingest ~/Downloads/chatgpt-export/conversations.json --tag chat-history
openmemory undo ~/Downloads/chatgpt-export/conversations.json
```

- Each conversation becomes one transcript, split into parts when it is long, tagged `chatgpt-export` or `claude-export`. Only text from the user and the assistant is kept: no tool calls, attachments or images.
- Lines that may hold a secret are removed and email addresses are masked before anything is uploaded. Preview with `--dry-run` and ask the user first: an export is their whole chat history.
- A rerun skips every part already imported, even if the conversation has grown since. To refresh, run `undo` first. Progress is kept per path, so pass the same `--ledger <file>` when a newer export is in another place.
- A directory is searched only for the exact name `conversations.json`. Give an export file with another name directly. Any other `.json` file is refused.

Use `--dry-run` on `ingest`, `backfill`, `undo`, `dream apply`, and `dream revert` to preview changes without modifying the graph.
