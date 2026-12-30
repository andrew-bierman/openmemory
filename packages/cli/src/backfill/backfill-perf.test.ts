import { describe, expect, test } from "bun:test";
import { groupThreads, humanThreads, type ThreadRow } from "./threads";

describe("backfill threads linear grouping", () => {
  test("folds small project groups into misc and keeps large project groups separate", () => {
    const rows: ThreadRow[] = [
      ...Array.from({ length: 16 }, (_, i) => ({
        harness: "codex",
        cwd: "/Users/me/Code/bigproj.worktrees/feat-1",
        started_at: `2026-06-${String((i % 20) + 1).padStart(2, "0")}T10:00:00Z`,
        title: `Task ${i}`,
        preview: `Implement feature ${i} cleanly`,
      })),
      {
        harness: "codex",
        cwd: "/Users/me/Code/tinyproj",
        started_at: "2026-06-01T10:00:00Z",
        title: "Small fix",
        preview: "Patch typo in readme",
      },
      {
        harness: "codex",
        cwd: "/Users/me/Code/bigproj",
        started_at: "2026-06-02T10:00:00Z",
        title: "Secret leak",
        preview: "Use ghp_secret1234567890 here",
      },
    ];

    const kept = humanThreads(rows);
    expect(kept).toHaveLength(18);
    const groups = groupThreads(kept);
    expect(groups.get("project-bigproj")).toHaveLength(16);
    expect(groups.has("project-tinyproj")).toBe(false);
    expect(groups.get("misc")).toHaveLength(1);
  });
});
