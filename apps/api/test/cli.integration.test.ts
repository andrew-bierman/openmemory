import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  repoRoot,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

// The real `openmemory` command, as a subprocess with no terminal, against a
// real local Worker: what a headless machine does, with the test standing in
// for the browser on another machine.
const cli = join(repoRoot, "packages/cli/src/main.ts");
const CODE = /\b([A-Z2-9]{4})-([A-Z2-9]{4})\b/;
let worker: WorkerProcess;
let directory = "";
let configDir = "";
let cookie = "";

function run(args: string[], input = "") {
  const child = spawn("bun", [cli, ...args, "--url", worker.baseUrl], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      // Nothing here may read the developer's own history or credentials.
      HOME: directory,
      OPENMEMORY_CONFIG_DIR: configDir,
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdin.end(input);
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const done = new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  return { done, stderr: () => stderr, stop: () => child.kill() };
}

/** Allows for a busy machine, where the harness default can be too short. */
const request = (path: string, init: RequestInit = {}) =>
  worker.fetch(path, { ...init, signal: AbortSignal.timeout(45_000) });

const browser = (path: string, body?: unknown) =>
  request(path, {
    method: body ? "POST" : "GET",
    headers: {
      cookie,
      origin: worker.baseUrl,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

async function shownCode(login: ReturnType<typeof run>) {
  await expect.poll(login.stderr, { timeout: 20_000 }).toMatch(CODE);
  const [, first, second] = login.stderr().match(CODE) ?? [];
  return `${first}${second}`;
}

async function signIn(decision: "approve" | "deny") {
  const login = run(["login", "--json"]);
  try {
    const userCode = await shownCode(login);
    const review = await browser(`/api/auth/device?user_code=${userCode}`);
    expect(await review.json()).toMatchObject({
      status: "pending",
      scope: expect.stringContaining("memory:write"),
    });
    const decided = await browser(`/api/auth/device/${decision}`, { userCode });
    expect(decided.status, await decided.clone().text()).toBe(200);
    return await login.done;
  } finally {
    login.stop();
  }
}

const memories = async () => {
  const response = await browser("/v1/memories?includeHistorical=false");
  expect(response.status).toBe(200);
  return (await response.json()) as { content: string; tags: string[] }[];
};

beforeAll(async () => {
  // Short-lived clients that poll keep tripping the pinned Wrangler's fatal
  // dropped connection; see scripts/playwright-local-api-server.sh.
  worker = await startWorker({}, { wranglerVersion: "4.151.2" });
  const root = join(homedir(), ".cache", "openmemory-cli-test");
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, "e2e-"));
  configDir = join(directory, "config");
  let session: Response | undefined;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    session = await request("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "headless@example.test",
        name: "Headless",
      }),
    });
    cookie = (session.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    if (session.ok && cookie.includes("session_token")) break;
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(session?.status, await session?.clone().text()).toBe(200);
  expect(cookie).toContain("session_token");
}, 180_000);

afterAll(async () => {
  await worker?.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("openmemory CLI on a headless machine", () => {
  test("a denied login saves nothing", async () => {
    const result = await signIn("deny");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    await expect(stat(join(configDir, "credentials.json"))).rejects.toThrow();
  }, 60_000);

  test("logs in by device code, ingests, resumes, undoes and logs out", async () => {
    const login = await signIn("approve");
    expect(login.code, login.stderr).toBe(0);
    const credentials = await stat(join(configDir, "credentials.json"));
    expect(credentials.mode & 0o777).toBe(0o600);

    const status = await run(["status", "--json"]).done;
    expect(status.code, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ ok: true });

    const file = join(directory, "memories.jsonl");
    await writeFile(
      file,
      [
        { content: "The staging server is named heron", type: "fact" },
        { content: "Deploys happen on Tuesdays", tags: ["ops"] },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    const first = await run(["ingest", file, "--tag", "e2e", "--json"]).done;
    expect(first.code, first.stderr).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ imported: 2, failed: 0 });
    const stored = await memories();
    expect(stored.map((memory) => memory.content).sort()).toEqual([
      "Deploys happen on Tuesdays",
      "The staging server is named heron",
    ]);
    for (const memory of stored) expect(memory.tags).toContain("e2e");

    const again = await run(["ingest", file, "--tag", "e2e", "--json"]).done;
    expect(JSON.parse(again.stdout)).toMatchObject({ imported: 0, skipped: 2 });
    expect(await memories()).toHaveLength(2);

    const notes = join(directory, "notes");
    await mkdir(notes);
    await writeFile(join(notes, "runbook.md"), "# Runbook\n\nRestart heron.");
    const docs = await run(["ingest", notes, "--json"]).done;
    expect(docs.code, docs.stderr).toBe(0);
    expect(await memories()).toHaveLength(3);

    for (const path of [file, notes]) {
      const undo = await run(["undo", path, "--json"]).done;
      expect(undo.code, undo.stderr).toBe(0);
    }
    expect(await memories()).toEqual([]);

    const logout = await run(["logout", "--json"]).done;
    expect(logout.code, logout.stderr).toBe(0);
    expect(JSON.parse(logout.stdout)).toMatchObject({ removed: true });
    expect((await run(["status"]).done).code).toBe(1);
  }, 90_000);

  test("backfills instruction files, and only with consent", async () => {
    const login = await signIn("approve");
    expect(login.code, login.stderr).toBe(0);
    await mkdir(join(directory, ".claude"), { recursive: true });
    await writeFile(
      join(directory, ".claude", "CLAUDE.md"),
      "Always use tabs in Makefiles.\n",
    );
    const args = ["backfill", "--source", "instructions", "--json"];

    const unconfirmed = await run(args).done;
    expect(unconfirmed.code).toBe(2);
    expect(await memories()).toEqual([]);

    const confirmed = await run([...args, "--yes"]).done;
    expect(confirmed.code, confirmed.stderr).toBe(0);
    expect(JSON.parse(confirmed.stdout)).toMatchObject({ imported: 1 });
    const [memory] = await memories();
    expect(memory?.content).toContain("Always use tabs");
    expect(memory?.tags).toContain("backfill");

    const undo = await run(["undo", "--backfill", "--json"]).done;
    expect(undo.code, undo.stderr).toBe(0);
    expect(await memories()).toEqual([]);
  }, 90_000);

  test("dreams inside a lens and leaves stored memories alone", async () => {
    const login = await signIn("approve");
    expect(login.code, login.stderr).toBe(0);
    const lens = await request("/v1/lenses/work", {
      method: "PUT",
      headers: {
        cookie,
        origin: worker.baseUrl,
        "content-type": "application/json",
      },
      body: JSON.stringify({ includeTags: ["work"] }),
    });
    expect(lens.status).toBe(200);
    const file = join(directory, "dream.jsonl");
    const statement = "Release checklist runs verify and wrangler tests before";
    await writeFile(
      file,
      [
        { content: `${statement} deploy`, tags: ["work"] },
        { content: `${statement} deploy heron`, tags: ["work"] },
        { content: `${statement} deploy osprey`, tags: ["personal"] },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    const ingested = await run(["ingest", file]).done;
    expect(ingested.code, ingested.stderr).toBe(0);
    const before = await memories();

    const analyzed = await run(["dream", "--lens", "work", "--json"]).done;
    expect(analyzed.code, analyzed.stderr).toBe(0);
    const proposed = JSON.parse(analyzed.stdout);
    expect(proposed).toMatchObject({
      lens: "work",
      nonDestructive: true,
      analyzedMemoryCount: 2,
      proposals: [{ kind: "merge_duplicate" }],
    });

    const applied = await run(["dream", "apply", proposed.id, "--json"]).done;
    expect(applied.code, applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout).run.status).toBe("applied");
    expect(await memories()).toEqual(before);
    const listed = await run(["dream", "runs", "--lens", "work"]).done;
    expect(listed.stdout).toContain(proposed.id);
    const reverted = await run(["dream", "revert", proposed.id]).done;
    expect(reverted.code, reverted.stderr).toBe(0);
    expect(await memories()).toEqual(before);

    const unknown = await run(["dream", "--lens", "nope"]).done;
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("No lens has this id");
    const undo = await run(["undo", file]).done;
    expect(undo.code, undo.stderr).toBe(0);
  }, 90_000);

  test("disconnecting the CLI from the dashboard ends its access", async () => {
    const login = await signIn("approve");
    expect(login.code, login.stderr).toBe(0);
    const connections = (await (
      await browser("/v1/oauth/connections")
    ).json()) as { clientId: string }[];
    expect(connections.length).toBeGreaterThan(0);
    for (const { clientId } of connections) {
      const revoked = await request(
        `/v1/oauth/connections/${encodeURIComponent(clientId)}`,
        { method: "DELETE", headers: { cookie, origin: worker.baseUrl } },
      );
      expect(revoked.status).toBe(200);
    }
    const status = await run(["status"]).done;
    expect(status.code).toBe(1);
    expect(status.stderr).toContain("openmemory login");
  }, 120_000);
});
