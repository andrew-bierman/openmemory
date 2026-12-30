import { describe, expect, test } from "bun:test";
import { groupThreads, humanThreads, normalizeCwd, redact } from "./collect";

const row = (preview: string, cwd = "/home/me/Code/app", title = "") => ({
  harness: "codex",
  cwd,
  started_at: "2026-12-01T00:00:00Z",
  title,
  preview,
});

describe("backfill collect", () => {
  test("normalizes home paths across macOS, Linux and external volumes", () => {
    expect(normalizeCwd("/Users/me/Code/x")).toBe("~/Code/x");
    expect(normalizeCwd("/home/me/.config")).toBe("~/.config");
    expect(normalizeCwd("/Volumes/Disk/Code/x")).toBe("~/Code/x");
  });

  test("drops automation boilerplate and prompts repeated by scheduled loops", () => {
    const rows = [
      row("Fix the login bug"),
      // Neither matches the boilerplate pattern: only the repeat count differs.
      ...Array.from({ length: 4 }, () => row("Sync the nightly report")),
      ...Array.from({ length: 3 }, () => row("Retry the build")),
      row("Run one heartbeat pass"),
      row("You are a conversation title generator"),
      row(""),
    ];
    expect(humanThreads(rows).map((r) => r.preview)).toEqual([
      "Fix the login bug",
      "Retry the build",
      "Retry the build",
      "Retry the build",
    ]);
  });

  test("groups by theme, then project, folding tiny projects into misc and skipping secrets", () => {
    const rows = [
      row("set up my dotfiles", "/home/me/Code/dotfiles"),
      ...Array.from({ length: 15 }, (_, i) =>
        row(`feature ${i}`, "/home/me/Code/shop.worktrees/a"),
      ),
      row("one-off", "/home/me/Code/tiny"),
      row("export GITHUB_TOKEN=ghp_x", "/home/me/Code/tiny"),
    ];
    const groups = groupThreads(rows);
    expect(groups.get("dotfiles-machine-setup")?.length).toBe(1);
    expect(groups.get("project-shop")?.length).toBe(15);
    expect(groups.get("misc")?.map((e) => e.ask)).toEqual(["one-off"]);
  });

  test("redacts secret-looking shell lines", () => {
    expect(redact("echo $API_KEY")).toBeUndefined();
    expect(redact("bun test")).toBe("bun test");
  });
});
