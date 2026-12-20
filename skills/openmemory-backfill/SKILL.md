---
name: openmemory-backfill
description: Backfill an OpenMemory account from a person's own history (agent threads in Atuin, shell history, GitHub repos and PRs, agent instruction files, chat-app memory exports). Use when someone wants to seed or populate OpenMemory, import past context, or migrate memories from another assistant.
---

# OpenMemory backfill

Turn the history a person already has into a few hundred to a few thousand atomic, sourced memories, review them, then import them over MCP. Every step before import is local and read-only.

```
collect (script) → extract (one agent per digest shard) → consolidate (one agent per theme) → review → import (script)
```

## 1. Collect digests

```sh
bun scripts/backfill/collect.ts --out ~/.cache/openmemory-backfill/digests
```

This writes small files: `threads-<theme>-NN.jsonl` (one line per human-started agent session: date, harness, cwd, title, first prompt, last reply), `shell-habits.txt`, `github-repos.txt`, `github-prs.txt`, and `instructions.txt` (paths of CLAUDE.md and AGENTS.md files). Each source is skipped when its tool is missing.

What to know:
- Most agent threads are automated (scheduled loops, heartbeats, title generators). The collector drops prompts repeated more than three times. Expect to keep about 5% of threads.
- Atuin shell history usually starts when Atuin was installed, so it's short. Atuin threads go further back because `atuin threads import` reads each harness's own store.
- Harness stores get pruned. Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30) at startup. Set it to a large number before collecting. Check other machines too, since Atuin sync may not cover every host.
- GitHub covers years and is often the best long-range source.
- Edit `DEFAULT_THEMES` in `collect.ts` or add a person's own themes (for example, a day job) so each shard stays on one topic.

## 2. Extract

Run one agent per shard (a Workflow fan-out works well). Each agent reads its whole file in pages and returns structured candidates:

```json
{"content": "...", "type": "fact|preference|decision|episode|insight|profile", "theme": "...", "tags": ["..."], "importance": 0.0, "observed_at": "YYYY-MM-DD", "evidence": "shard + date/title or file path"}
```

Give each extractor these rules (they produced good results):
- Keep: identity and role; standing preferences and rules for agents; machines, hosts and tools; projects (what, stack, status, repo); decisions with reasons; recurring problems with known fixes; collaborators and roles; durable lessons; glossary terms.
- Skip: one-off task chatter, transient CI or PR status, automation boilerplate, vague statements.
- Never include secrets, tokens, passwords, or anyone's email address or phone number.
- Each memory stands alone, in third person, names the project or tool, and dates anything time-bound ("As of 2026-12, ...").
- Every memory is grounded in the material read, with `evidence` saying where.
- Aim for 25 to 70 per shard. Instruction files deserve importance 0.8 to 1.0.

## 3. Consolidate

Group all candidates by `theme` and give each group to one agent. The agent merges duplicates (keeping the most specific wording, the latest date and the highest importance), resolves conflicts in favour of newer evidence, drops anything transient or unsafe, and keeps distinct facts. The point is to remove duplicates, not to shrink the set.

Write the result as JSONL, one memory per line, adding `"tags": [..., "backfill"]` and `"metadata": {"source": "backfill"}`.

## 4. Review

Before importing, show the person a sample from every theme and the total count, and run a secret scan on the file. A memory store is only as good as its worst entries, and an import is cheaper to fix before it happens than after.

## 5. Import

```sh
bun scripts/memory-import.ts login                      # once: browser OAuth, stores a refresh token
bun scripts/memory-import.ts import memories.jsonl --dry-run
bun scripts/memory-import.ts import memories.jsonl --concurrency=4
```

Fields other than `content`, `type`, `tags` and `metadata` are kept in metadata. The import is idempotent: progress (content key and new memory id) is recorded in `<file>.imported`, so a rerun skips what already landed.

To take a batch back out, run `bun scripts/memory-import.ts undo memories.jsonl`. It forgets every memory that import created (a soft forget, hidden from recall) and clears them from the state file. Tag every batch distinctly (for example `backfill`, `chatgpt-export`) so it can also be found by tag in search.

When the browser runs on a different machine from the CLI, the `127.0.0.1` callback page won't load. Copy that URL from the address bar and request it from the CLI's machine (`curl '<url>'`).

## Chat-app memories

Claude.ai and ChatGPT hold their own memories about the person. The export prompt in `docs/chat-handoff-prompt.md` turns them into JSONL in the same format. Merge that file with the consolidated set before review.
