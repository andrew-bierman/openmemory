import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  getMcpEndpoints,
  MCP_CLIENT_IDS,
  MCP_CLIENT_PRESETS,
} from "./mcp-clients";

const BASE = "https://openmemory.biermancollective.com";
const SHELLS = [
  { args: ["--norc", "--noprofile", "-c"], shell: "bash" },
  // `-f` skips the start-up files; zsh still refuses an unquoted `?`.
  { args: ["-f", "-c"], shell: "zsh" },
] as const;
const ADDRESSES = [
  getMcpEndpoints(BASE),
  getMcpEndpoints(BASE, "3f9a1c2b7d4e"),
  getMcpEndpoints(BASE, null, "coding"),
  getMcpEndpoints(BASE, "3f9a1c2b7d4e", "coding"),
];
/** An API address someone else could have put in a link or a config. */
const HOSTILE = getMcpEndpoints(
  'https://example.com/$(id)`id`"$HOME"\\!x',
  null,
  "coding",
);
const COMMANDS = MCP_CLIENT_IDS.flatMap((id) =>
  ADDRESSES.flatMap((endpoints) =>
    MCP_CLIENT_PRESETS[id]
      .snippets(endpoints)
      .filter((snippet) => snippet.language === "bash")
      .map(({ code }) => ({ code, id, url: endpoints.mcpUrl })),
  ),
);

/** Stands in for npx, claude and codex: prints each argument on its own line. */
const bin = mkdtempSync(join(tmpdir(), "openmemory-connect-"));

/** Runs a copied command and returns the last argument the client got. */
function runCopied(shell: string, args: readonly string[], code: string) {
  // Needs the shell installed: a missing one fails here on purpose.
  const output = execFileSync(shell, [...args, code], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    },
  });
  return output.trimEnd().split("\n").at(-1);
}

beforeAll(() => {
  for (const name of ["npx", "claude", "codex"]) {
    const file = join(bin, name);
    writeFileSync(file, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    chmodSync(file, 0o755);
  }
});

afterAll(() => rmSync(bin, { recursive: true }));

describe("copied commands in a real shell", () => {
  test("cover every client that has a command", () => {
    expect([...new Set(COMMANDS.map(({ id }) => id))]).toEqual([
      "add-mcp",
      "claude-code",
      "codex",
    ]);
    expect(COMMANDS).toHaveLength(3 * ADDRESSES.length);
  });

  for (const { args, shell } of SHELLS) {
    test(`${shell} passes the exact address as one argument`, () => {
      for (const { code, url } of COMMANDS) {
        expect(runCopied(shell, args, code)).toBe(url);
      }
    });

    test(`${shell} runs nothing hidden in an address`, () => {
      for (const id of ["add-mcp", "claude-code", "codex"] as const) {
        const [snippet] = MCP_CLIENT_PRESETS[id].snippets(HOSTILE);
        expect(runCopied(shell, args, snippet?.code ?? "")).toBe(
          "https://example.com/%24(id)%60id%60%22%24HOME%22%5c%21x/mcp?lens=coding",
        );
      }
    });
  }
});
