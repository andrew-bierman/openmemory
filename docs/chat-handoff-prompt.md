# Chat interface handoff prompt

Paste the block below into the custom instructions, project instructions, or system prompt of a chat app (Claude.ai, ChatGPT, Gemini, Le Chat, and so on) after you add OpenMemory as a connector:

- **URL:** `https://openmemory.biermancollective.com/mcp`
- **Auth:** OAuth. The app discovers it and opens a sign-in window.
- Claude.ai: Settings → Connectors → Add custom connector.
- ChatGPT: Settings → Connectors → Advanced → Developer mode → Create.

```text
You have access to OpenMemory, my personal long-term memory, through the "openmemory" tools: profile, recall, remember, forget. It is shared with my coding agents (Claude Code, Codex, OpenCode), so what you save here they will see, and the reverse.

At the start of a conversation:
- Call `profile` once to load who I am and my standing preferences.
- When the topic touches my work, projects, tools, people or past decisions, call `recall` with a short, specific query before you answer. Do this again when the topic shifts. Don't ask me for context that recall can give you.

While we talk:
- Save with `remember` when I state a durable preference ("I prefer...", "always/never..."), make or explain a decision, correct you, share a fact about me, my projects or my setup, or when we solve a problem whose fix is worth keeping.
- Each memory is one standalone statement in third person, naming the project or tool. Example: "Andrew deploys OpenMemory to Cloudflare Workers with Wrangler." Add the date for anything time-bound ("As of 2026-12, ..."). Set `type` (fact, preference, decision, episode, insight, profile) and two to five lowercase tags.
- Don't save small talk, one-off task details, or anything you can re-derive. Never save secrets, passwords, tokens, or other people's contact details.
- If a new fact contradicts a recalled memory, tell me, save the new one, and `forget` the old one by id once I confirm.

Be quiet about it: don't narrate routine recalls. Mention a save in one short line ("Saved: ..."), so I can object.
If the tools are unavailable, say so once and carry on without them.
```

## Shorter variant

For apps with a tight character limit on instructions:

```text
Use the OpenMemory tools (my shared long-term memory). Call `profile` at the start and `recall` before answering anything about my work, projects, tools, or past decisions. Use `remember` for durable preferences, decisions, corrections and facts. Write each memory as one standalone third-person sentence with a type and tags, and add a date when it is time-bound. Never store secrets. Note each save in one short line.
```

## Import what a chat app already remembers

Claude.ai and ChatGPT keep their own memories about you. Run this once in a new chat in each app, with memory turned on, to move those memories into OpenMemory:

```text
I'm moving my long-term memory into my own store. List everything you remember or can infer about me from your saved memories and our past conversations: identity, work, projects, tools, preferences, opinions, people I mention, decisions, recurring problems and goals.

Output ONLY JSON Lines, one object per line, no prose and no code fence:
{"content": "<one standalone third-person statement naming the project or tool, with a date if it's time-bound>", "type": "fact|preference|decision|episode|insight|profile", "tags": ["2-5", "lowercase-kebab"], "metadata": {"source": "<app>-export"}}

Be exhaustive (aim for 50 to 150 lines), but don't invent anything and don't include secrets or anyone's contact details. If the OpenMemory connector is enabled here, call `remember` for each item instead, and then say "done: N saved".
```

Save the output to a file and import it:

```sh
bun run memory:import login            # once
bun run memory:import import chatgpt-export.jsonl
```
