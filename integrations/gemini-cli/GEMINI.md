# OpenMemory Extension

Use the `openmemory` MCP server (`https://openmemory.biermancollective.com/mcp`) as your shared long-term memory across agents.

- **Recall first**: call `recall(query, limit)` at the start of a task when prior preferences, decisions, or project context could affect your work, when the topic shifts, or before asking something the user may have already answered.
- **Write durable context**: call `remember(content, type, tags, metadata)` with self-contained third-person statements for lasting preferences, decisions (with reasons), facts, lessons, or procedures. Never store secrets, tokens, or transient chatter.
- **Correct by replacing**: there is no update tool — store the new statement with `remember`, then remove the outdated one with `forget(id, reason)`.
- **CLI & backfill**: see `skills/openmemory/SKILL.md` (and its `references/cli.md` and `references/backfill.md`) for full guidance.
