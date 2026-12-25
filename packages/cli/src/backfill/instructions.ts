import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { documentItems } from "../ingest/items";
import { removeSecretLines } from "./secrets";
import {
  type Candidate,
  type Log,
  metadataFor,
  type SourcePlan,
  tagsFor,
} from "./shared";

const FILES = [
  ".claude/CLAUDE.md",
  ".codex/AGENTS.md",
  ".config/opencode/AGENTS.md",
  ".gemini/GEMINI.md",
];

export function collectInstructions(
  home: string,
  log: Log,
  write: (name: string, text: string) => void,
) {
  const found = FILES.map((file) => join(home, file)).filter(existsSync);
  write("instructions.txt", found.join("\n") + "\n");
  log(`instructions: ${found.length} files listed`);
}

export function planInstructions(home: string, log: Log): SourcePlan {
  const candidates: Candidate[] = [];
  let redacted = 0;
  let found = 0;
  for (const file of FILES) {
    const path = join(home, file);
    if (!existsSync(path)) continue;
    found++;
    const title = `~/${file}`;
    let raw: string;
    let changed: string;
    try {
      raw = readFileSync(path, "utf8");
      changed = statSync(path).mtime.toISOString();
    } catch {
      log(`instructions: could not read ${title}`);
      continue;
    }
    const safe = removeSecretLines(raw);
    redacted += safe?.removed ?? 1;
    if (!safe?.text.trim()) continue;
    for (const part of documentItems(title, safe.text)) {
      candidates.push({
        date: changed,
        item: {
          ...part,
          tags: tagsFor("instructions", "agent-instructions"),
          metadata: metadataFor("instructions", changed.slice(0, 10), {
            path: title,
          }),
        },
      });
    }
  }
  return {
    candidates,
    redacted,
    unavailable: found ? undefined : "no agent instruction files found",
  };
}
