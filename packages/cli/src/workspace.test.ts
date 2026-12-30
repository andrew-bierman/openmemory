import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type CliDeps, runCli } from "./cli";

type Seen = {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
};
let directory: string;
let out: string[];
let err: string[];
let seen: Seen[];

const baseUrl = "https://memory.example.test";

const server = (
  reply?: (
    method: string,
    path: string,
    body?: unknown,
  ) => Response | undefined,
  extra: Partial<CliDeps> = {},
): CliDeps => ({
  baseUrl,
  configDir: join(directory, "config"),
  home: directory,
  env: { OPENMEMORY_ACCESS_TOKEN: "test-token" },
  sleep: async () => {},
  out: (line) => out.push(line),
  err: (line) => err.push(line),
  fetch: async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = `${url.pathname}${url.search}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = init?.headers
      ? Object.fromEntries(new Headers(init.headers).entries())
      : undefined;
    seen.push({
      method,
      path,
      ...(body !== undefined ? { body } : {}),
      ...(headers?.["x-openmemory-sandbox"]
        ? { headers: { "x-openmemory-sandbox": headers["x-openmemory-sandbox"] } }
        : {}),
    });
    const custom = reply?.(method, path, body);
    if (custom) return custom;
    return Response.json({ ok: true });
  },
  ...extra,
});

const usage = async (args: string[], pattern: RegExp) => {
  expect(await runCli(args, server())).toBe(2);
  expect(err.join("\n")).toMatch(pattern);
  expect(seen).toEqual([]);
};

beforeEach(() => {
  const root = join(homedir(), ".cache", "openmemory-xhigh", "cli-workspace-test");
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, "run-"));
  out = [];
  err = [];
  seen = [];
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("list & update", () => {
  test("list passes keyset filters and renders pagination summary", async () => {
    const code = await runCli(
      [
        "list",
        "--limit",
        "10",
        "--status",
        "historical",
        "--type",
        "decision",
        "--tag",
        "infra",
        "--lens",
        "ops",
        "--q",
        "wrangler",
        "--sort",
        "created",
        "--order",
        "asc",
        "--cursor",
        "cur_123",
      ],
      server(() =>
        Response.json({
          items: [
            {
              id: "mem_10",
              content: "Deploy workers via wrangler.",
              type: "decision",
              status: "active",
              utilityQ: 0.82,
              tags: ["infra"],
            },
          ],
          nextCursor: "cur_456",
          totalEstimate: 42,
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]?.method).toBe("GET");
    expect(seen[0]?.path).toBe(
      "/v1/memories?status=historical&limit=10&type=decision&tag=infra&lens=ops&q=wrangler&sort=created&order=asc&cursor=cur_123",
    );
    expect(out[0]).toContain("[mem_10] Deploy workers via wrangler.");
    expect(out[0]).toContain("Q=0.82");
    expect(out[0]).toContain("next cursor: cur_456");
  });

  test("update sends PATCH with relationship, temporal window, and stdin support", async () => {
    const code = await runCli(
      [
        "update",
        "mem_1",
        "-",
        "--rel",
        "extends",
        "--tag",
        "ops",
        "--confidence",
        "0.95",
        "--importance",
        "0.8",
        "--valid-from",
        "2026-03-01",
        "--valid-until",
        "2026-12-31",
      ],
      server(
        () =>
          Response.json({
            id: "mem_2",
            content: "Extended runbook details from stdin.",
            type: "procedure",
          }),
        { stdin: async () => "Extended runbook details from stdin.\n" },
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "PATCH",
      path: "/v1/memories/mem_1",
      body: {
        content: "Extended runbook details from stdin.",
        relationship: "extends",
        tags: ["ops"],
        confidence: 0.95,
        importance: 0.8,
        validFrom: "2026-03-01T00:00:00.000Z",
        validUntil: "2026-12-31T00:00:00.000Z",
        source: "cli",
      },
    });
    expect(out[0]).toContain("Updated mem_1 -> mem_2 (extends)");
  });

  test("update reports missing memory cleanly and blocks traversal ids", async () => {
    expect(
      await runCli(
        ["update", "mem_missing", "New content"],
        server(() => Response.json({ error: "not_found" }, { status: 404 })),
      ),
    ).toBe(1);
    expect(err[0]).toContain("No memory mem_missing.");

    seen = [];
    err = [];
    expect(await runCli(["update", "..", "New content"], server())).toBe(1);
    expect(err[0]).toContain("not a memory id");
    expect(seen).toEqual([]);
  });

  test.each([
    [["list", "extra"], /Unexpected argument/],
    [["list", "--status", "bogus"], /--status must be one of/],
    [["list", "--sort", "score"], /--sort must be one of/],
    [["list", "--order", "sideways"], /--order must be one of/],
    [["update", "mem_1"], /update needs <id> and the new text/],
    [["update", "mem_1", "x", "--rel", "blocks"], /--rel must be one of/],
    [
      [
        "update",
        "mem_1",
        "x",
        "--valid-from",
        "2026-06-01",
        "--valid-until",
        "2026-01-01",
      ],
      /--valid-until must be after --valid-from/,
    ],
  ])("%j is a usage error", (args, pattern) => usage(args, pattern));
});

describe("snapshot, export, and lens management", () => {
  test("snapshot list and snapshot create hit /v1/snapshots", async () => {
    expect(
      await runCli(
        ["snapshot", "list"],
        server(() =>
          Response.json({
            snapshots: [
              {
                id: "snap_1",
                label: "pre-cleanup",
                reason: "manual",
                memoryCount: 40,
                edgeCount: 15,
                createdAt: "2026-06-01T00:00:00.000Z",
              },
            ],
            usage: { manual: 1, auto: 0 },
            limits: { maxSnapshots: 5 },
          }),
        ),
      ),
    ).toBe(0);
    expect(out[0]).toContain('snap_1  "pre-cleanup"');
    expect(out[0]).toContain("Manual snapshots: 1/5");

    out = [];
    seen = [];
    expect(
      await runCli(
        ["snapshot", "create", "--label", "before-dream"],
        server(() =>
          Response.json(
            {
              id: "snap_2",
              label: "before-dream",
              reason: "manual",
              memoryCount: 40,
              edgeCount: 15,
            },
            { status: 201 },
          ),
        ),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/snapshots",
      body: { label: "before-dream" },
    });
    expect(out[0]).toContain("Created snapshot snap_2");
  });

  test("export saves private 0600 output file and supports --profile gemini", async () => {
    const outPath = join(directory, "export.zip");
    const archiveB64 = Buffer.from("PK\x03\x04demo").toString("base64");
    const code = await runCli(
      ["export", "--profile", "gemini", "--out", outPath],
      server(() =>
        Response.json(
          {
            key: "exports/t1/2026-gemini.zip",
            bytes: 128,
            memoryCount: 12,
            edgeCount: 0,
            writtenToR2: true,
            profile: "gemini",
            archive: archiveB64,
          },
          { status: 201 },
        ),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/exports?profile=gemini",
    });
    expect(existsSync(outPath)).toBe(true);
    expect(readFileSync(outPath).toString("utf8")).toBe("PK\x03\x04demo");
    expect(statSync(outPath).mode & 0o777).toBe(0o600);
  });

  test("lens create, assign, and delete hit /v1/lenses/:id endpoints", async () => {
    expect(
      await runCli(
        [
          "lens",
          "create",
          "work",
          "--name",
          "Work",
          "--match",
          "any",
          "--include-tag",
          "work",
          "--exclude-tag",
          "personal",
          "--type",
          "decision",
          "--consolidated",
        ],
        server(() => Response.json({ id: "work", name: "Work" })),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "PUT",
      path: "/v1/lenses/work",
      body: {
        name: "Work",
        match: "any",
        includeTags: ["work"],
        excludeTags: ["personal"],
        types: ["decision"],
        consolidated: true,
      },
    });
    expect(out[0]).toBe("Saved lens work (Work).");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["lens", "assign", "work", "--include", "mem_1", "--exclude", "mem_2"],
        server(() => Response.json({ lensId: "work", included: 1, excluded: 1 })),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/lenses/work/memories",
      body: { include: ["mem_1"], exclude: ["mem_2"] },
    });
    expect(out[0]).toContain("+1 included, -1 excluded");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["lens", "delete", "work"],
        server(() => Response.json({ deleted: "work" })),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({ method: "DELETE", path: "/v1/lenses/work" });
    expect(out[0]).toBe("Deleted lens work.");
  });

  test.each([
    [["snapshot", "bogus"], /Unknown snapshot command/],
    [["snapshot", "list", "--label", "x"], /--label only applies/],
    [["snapshot", "restore", "snap_1"], /requires --confirm-tenant/],
    [
      ["snapshot", "restore", "snap_1", "--confirm-tenant", "t1", "--mode", "bad"],
      /--mode must be one of/,
    ],
    [["snapshot", "delete"], /needs exactly one snapshot id/],
    [["snapshot", "list", "--sandbox", "abc123def456"], /--sandbox does not apply/],
    [["sandbox", "bogus"], /Unknown sandbox command/],
    [["sandbox", "create"], /needs a name/],
    [["sandbox", "promote", "bad-id"], /12-character lowercase/],
    [["sandbox", "delete"], /needs exactly one sandbox id/],
    [["sandbox", "list", "--sandbox", "abc123def456"], /--sandbox does not apply/],
    [["export", "--profile", "csv"], /--profile must be/],
    [["export", "--out", "-"], /--out must be a file path/],
    [["repair", "extra"], /Unexpected argument/],
    [["lens", "bogus"], /Unknown lens command/],
    [["lens", "create"], /needs exactly one lens id/],
    [["lens", "create", "work", "--match", "none"], /--match must be/],
    [["lens", "assign", "work"], /requires at least one --include/],
    [["list", "--sandbox", "INVALID"], /12-character lowercase/],
  ])("%j is a usage error", (args, pattern) => usage(args, pattern));

  test("snapshot restore and delete hit /v1/snapshots/:id endpoints", async () => {
    expect(
      await runCli(
        [
          "snapshot",
          "restore",
          "snap_1",
          "--confirm-tenant",
          "tenant-a",
          "--mode",
          "merge",
          "--conflict-policy",
          "overwrite",
          "--preview",
        ],
        server(() =>
          Response.json({
            preview: true,
            memoriesToImport: 18,
          }),
        ),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/snapshots/snap_1/restore",
      body: {
        confirmTenantId: "tenant-a",
        preview: true,
        mode: "merge",
        conflictPolicy: "overwrite",
      },
    });
    expect(out[0]).toContain("Previewed restore of snapshot snap_1");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["snapshot", "delete", "snap_1"],
        server(() => Response.json({ deleted: true, id: "snap_1" })),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({ method: "DELETE", path: "/v1/snapshots/snap_1" });
    expect(out[0]).toBe("Deleted snapshot snap_1.");
  });

  test("sandbox list, create, promote, delete and global --sandbox header work end-to-end", async () => {
    expect(
      await runCli(
        ["sandbox", "list"],
        server(() =>
          Response.json({
            sandboxes: [
              {
                id: "abc123def456",
                name: "staging-test",
                seededMemoryCount: 25,
                seededEdgeCount: 8,
              },
            ],
            limits: { maxSandboxes: 3 },
          }),
        ),
      ),
    ).toBe(0);
    expect(out[0]).toContain('abc123def456  "staging-test"');
    expect(out[0]).toContain("Sandboxes: 1/3");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["sandbox", "create", "experiment"],
        server(() =>
          Response.json(
            {
              id: "abc123def456",
              name: "experiment",
              seededMemoryCount: 25,
              seededEdgeCount: 8,
            },
            { status: 201 },
          ),
        ),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/sandboxes",
      body: { name: "experiment" },
    });
    expect(out[0]).toContain("Use --sandbox abc123def456 to target it.");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["list", "--sandbox", "abc123def456"],
        server(() => Response.json({ items: [] })),
      ),
    ).toBe(0);
    expect(seen[0]?.headers).toEqual({
      "x-openmemory-sandbox": "abc123def456",
    });

    seen = [];
    out = [];
    expect(
      await runCli(
        [
          "sandbox",
          "promote",
          "abc123def456",
          "--preview",
          "--conflict-policy",
          "semantic_merge",
        ],
        server(() => Response.json({ preview: true, memoriesToImport: 4 })),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/sandboxes/abc123def456/promote",
      body: { preview: true, conflictPolicy: "semantic_merge" },
    });
    expect(out[0]).toContain("Previewed promotion of sandbox abc123def456");

    seen = [];
    out = [];
    expect(
      await runCli(
        ["sandbox", "delete", "abc123def456"],
        server(() =>
          Response.json({
            deleted: true,
            id: "abc123def456",
            memoriesDeleted: 25,
          }),
        ),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "DELETE",
      path: "/v1/sandboxes/abc123def456",
    });
    expect(out[0]).toBe(
      "Deleted sandbox abc123def456 (25 memories purged).",
    );
  });

  test("repair triggers POST /v1/index/repair and prints diagnostic summary", async () => {
    expect(
      await runCli(
        ["repair"],
        server(() =>
          Response.json(
            {
              attempted: 12,
              expectedVectors: 12,
              indexed: 12,
              failed: 0,
              skipped: 0,
              purgeableMemories: 2,
              vectorizeConfigured: true,
              staleVectors: { attempted: 2, deleted: 2 },
              semanticIndex: { status: "healthy" },
            },
            { status: 202 },
          ),
        ),
      ),
    ).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/index/repair",
      body: {},
    });
    expect(out[0]).toBe(
      "Index repair: indexed=12/12, failed=0, skipped=0, stale vectors purged=2 [status=healthy].",
    );
  });
});
