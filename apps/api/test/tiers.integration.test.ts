import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PLAN_LIMITS } from "@openmemory/core";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

type AccountPayload = {
  user: { id: string; email: string; name: string };
  workspace: { id: string; name: string; plan: string; tenantId: string };
  plan: "free" | "pro";
  limits: typeof PLAN_LIMITS.free | typeof PLAN_LIMITS.pro;
  usage: {
    activeMemories: number;
    dailyWrites: number;
    dailyRecalls: number;
    dailyExports: number;
    oauthClients?: number;
    workspaceMembers?: number;
    dayUtc: string;
    resetsAt: string;
  };
  limitRequestUrl?: string;
};

type PlanErrorBody = {
  error: string;
  message: string;
  plan: string;
  limit?: number;
  used?: number;
  resetAt?: string;
  limitRequestUrl?: string;
};

test("open multi-tenant signup isolates tenants, enforces free-tier quotas with GitHub CTA, and unlocks pro access", async () => {
  const server = await startLocalFixtureWorker();
  try {
    const signUpViaOtp = async (email: string, ip: string) => {
      const sendRes = await fetch(
        `${server.baseUrl}/api/auth/email-otp/send-verification-otp`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: server.baseUrl,
            "cf-connecting-ip": ip,
          },
          body: JSON.stringify({ email, type: "sign-in" }),
        },
      );
      expect(sendRes.status).toBe(200);

      const otpRes = await fetch(
        `${server.baseUrl}/api/__test/otp?email=${encodeURIComponent(email)}`,
      );
      const { otp } = (await otpRes.json()) as { otp?: string };
      expect(otp).toMatch(/^\d{6}$/);

      const verifyRes = await fetch(
        `${server.baseUrl}/api/auth/sign-in/email-otp`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: server.baseUrl,
            "cf-connecting-ip": ip,
          },
          body: JSON.stringify({ email, otp }),
        },
      );
      expect(verifyRes.status).toBe(200);
      const cookie = verifyRes.headers.get("set-cookie")?.split(";")[0] ?? "";
      expect(cookie).toBeTruthy();
      return cookie;
    };

    const authed = (cookie: string, path: string, init: RequestInit = {}) =>
      fetch(`${server.baseUrl}${path}`, {
        ...init,
        headers: {
          cookie,
          origin: server.baseUrl,
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...init.headers,
        },
      });

    // 1. Two external users sign up self-serve via OTP with zero pre-provisioning.
    const emailA = `free-a-${crypto.randomUUID()}@example.test`;
    const emailB = `free-b-${crypto.randomUUID()}@example.test`;
    const cookieA = await signUpViaOtp(emailA, "198.51.100.11");
    const cookieB = await signUpViaOtp(emailB, "198.51.100.12");

    const accountA = (await (
      await authed(cookieA, "/v1/account")
    ).json()) as AccountPayload;
    const accountB = (await (
      await authed(cookieB, "/v1/account")
    ).json()) as AccountPayload;

    expect(accountA.plan).toBe("free");
    expect(accountA.workspace.plan).toBe("free");
    expect(accountA.limits).toEqual(PLAN_LIMITS.free);
    expect(accountA.limitRequestUrl).toMatch(
      /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
    );
    expect(accountB.plan).toBe("free");
    expect(accountA.workspace.tenantId).not.toBe(accountB.workspace.tenantId);

    // 2. Strict tenant isolation between self-serve free users.
    const createA = await authed(cookieA, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        content: "Tenant A secret project codename is Nebula-7741.",
        tags: ["secret-a"],
      }),
    });
    expect(createA.status).toBe(201);

    const listB = (await (
      await authed(cookieB, "/v1/memories")
    ).json()) as Array<{ content: string }>;
    expect(listB).toHaveLength(0);

    const searchB = (await (
      await authed(cookieB, "/v1/search", {
        method: "POST",
        body: JSON.stringify({ q: "Nebula-7741", limit: 10 }),
      })
    ).json()) as Array<{ content: string }>;
    expect(searchB).toHaveLength(0);

    // 3. Free tier content length limit (maxMemoryChars = 8_000).
    const tooLarge = await authed(cookieA, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        content: "x".repeat(PLAN_LIMITS.free.maxMemoryChars + 1),
      }),
    });
    expect(tooLarge.status).toBe(400);
    const tooLargeBody = (await tooLarge.json()) as PlanErrorBody;
    expect(tooLargeBody.error).toBe("memory_content_too_large");
    expect(tooLargeBody.limitRequestUrl).toBe(accountA.limitRequestUrl);
    expect(tooLargeBody.message).toContain(accountA.limitRequestUrl!);

    // 4. Free tier blocks Pro-only async queue/workflow ingestion (403 + CTA).
    const asyncBlocked = await authed(cookieA, "/v1/sources/async", {
      method: "POST",
      body: JSON.stringify({
        title: "Blocked async source",
        content: "Async queue/workflow ingestion should require Pro.",
      }),
    });
    expect(asyncBlocked.status).toBe(403);
    const asyncBlockedBody = (await asyncBlocked.json()) as PlanErrorBody;
    expect(asyncBlockedBody.error).toBe("pro_plan_required");
    expect(asyncBlockedBody.limitRequestUrl).toBe(accountA.limitRequestUrl);

    // 5. Free tier daily export limit (3/day).
    for (let i = 0; i < PLAN_LIMITS.free.dailyExports; i++) {
      expect(
        (await authed(cookieA, "/v1/exports", { method: "POST" })).status,
      ).toBe(201);
    }
    const fourthExport = await authed(cookieA, "/v1/exports", {
      method: "POST",
    });
    expect(fourthExport.status).toBe(429);
    const fourthExportBody = (await fourthExport.json()) as PlanErrorBody;
    expect(fourthExportBody.error).toBe("daily_export_limit_exceeded");
    expect(fourthExportBody.resetAt).toBeTruthy();
    expect(fourthExportBody.limitRequestUrl).toBe(accountA.limitRequestUrl);

    // 6. Free tier OAuth client limit (3 clients).
    for (let i = 0; i < PLAN_LIMITS.free.maxOAuthClients; i++) {
      const res = await authed(cookieA, "/v1/oauth/clients", {
        method: "POST",
        body: JSON.stringify({
          name: `Free Client ${i + 1}`,
          redirectUris: [`http://127.0.0.1:4100${i}/callback`],
        }),
      });
      expect(res.status).toBe(201);
    }
    const fourthClient = await authed(cookieA, "/v1/oauth/clients", {
      method: "POST",
      body: JSON.stringify({
        name: "Free Client 4",
        redirectUris: ["http://127.0.0.1:41009/callback"],
      }),
    });
    expect(fourthClient.status).toBe(429);
    expect(((await fourthClient.json()) as PlanErrorBody).error).toBe(
      "oauth_client_limit_exceeded",
    );

    // 7. Free tier workspace member limit (owner + 2 invites = 3 seats; 3rd invite blocked).
    for (let i = 0; i < PLAN_LIMITS.free.maxWorkspaceMembers - 1; i++) {
      const inviteRes = await authed(
        cookieA,
        `/v1/workspaces/${accountA.workspace.id}/invitations`,
        {
          method: "POST",
          body: JSON.stringify({
            email: `teammate-${i}@example.test`,
            role: "member",
          }),
        },
      );
      expect(inviteRes.status).toBe(201);
    }
    const overflowInvite = await authed(
      cookieA,
      `/v1/workspaces/${accountA.workspace.id}/invitations`,
      {
        method: "POST",
        body: JSON.stringify({
          email: "teammate-overflow@example.test",
          role: "member",
        }),
      },
    );
    expect(overflowInvite.status).toBe(429);
    expect(((await overflowInvite.json()) as PlanErrorBody).error).toBe(
      "workspace_member_limit_exceeded",
    );

    // Account usage reports accepted + pending invitations consistently with seat enforcement.
    const accountAfterInvites = (await (
      await authed(cookieA, "/v1/account")
    ).json()) as AccountPayload;
    expect(accountAfterInvites.usage.workspaceMembers).toBe(
      PLAN_LIMITS.free.maxWorkspaceMembers,
    );

    // 7b. PATCH 404 must not burn daily writes; oversized conversation chunk is rejected;
    // bulk non-active import cannot bypass Free daily write quotas.
    const writesBefore404 = accountAfterInvites.usage.dailyWrites;
    const missingPatch = await authed(cookieA, "/v1/memories/mem_missing", {
      method: "PATCH",
      body: JSON.stringify({ content: "Does not exist" }),
    });
    expect(missingPatch.status).toBe(404);
    const accountAfter404 = (await (
      await authed(cookieA, "/v1/account")
    ).json()) as AccountPayload;
    expect(accountAfter404.usage.dailyWrites).toBe(writesBefore404);

    const oversizedConv = await authed(cookieA, "/v1/conversations", {
      method: "POST",
      body: JSON.stringify({
        conversationId: "conv-oversized",
        messages: [
          {
            role: "user",
            content: "z".repeat(PLAN_LIMITS.free.maxMemoryChars + 200),
          },
        ],
      }),
    });
    expect(oversizedConv.status).toBe(400);
    expect(((await oversizedConv.json()) as PlanErrorBody).error).toBe(
      "memory_content_too_large",
    );

    const nowIso = new Date().toISOString();
    const nonActiveBulkImport = await authed(cookieA, "/v1/imports", {
      method: "POST",
      body: JSON.stringify({
        confirmTenantId: accountA.workspace.tenantId,
        mode: "merge",
        conflictPolicy: "skip",
        export: {
          version: 1,
          exportedAt: nowIso,
          memories: Array.from({ length: 60 }, (_, idx) => ({
            id: `mem_archived_${idx}`,
            content: `Archived bulk ${idx}`,
            source: "api",
            tags: [],
            metadata: {},
            type: "fact",
            status: "archived",
            isLatest: false,
            confidence: 0.5,
            importance: 0.5,
            entityIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          })),
          edges: [],
        },
      }),
    });
    expect(nonActiveBulkImport.status).toBe(429);
    expect(((await nonActiveBulkImport.json()) as PlanErrorBody).error).toBe(
      "daily_write_limit_exceeded",
    );

    // 8. Free tier daily writes limit (50/day; we already wrote 1 memory above).
    // Use a fresh user B to exhaust dailyWrites cleanly without tripping 60 req/min RPM!
    const sourceText = Array.from(
      { length: 26 },
      (_, i) => `Chunk ${i} knowledge block ${"a".repeat(380)}`,
    ).join("\n\n");
    // Ingesting a chunked source consumes 1 daily write per chunk.
    // Let's write 49 individual memories for User B in a batch under 60 RPM (50 total).
    for (let i = 0; i < PLAN_LIMITS.free.dailyWrites; i++) {
      const res = await authed(cookieB, "/v1/memories", {
        method: "POST",
        body: JSON.stringify({ content: `Daily write #${i + 1}` }),
      });
      expect(res.status, `write ${i + 1}`).toBe(201);
    }
    const overDailyWrites = await authed(cookieB, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({ content: "Daily write #51 should fail" }),
    });
    expect(overDailyWrites.status).toBe(429);
    const overWritesBody = (await overDailyWrites.json()) as PlanErrorBody;
    expect(overWritesBody.error).toBe("daily_write_limit_exceeded");
    expect(overWritesBody.limitRequestUrl).toBe(accountA.limitRequestUrl);

    // Index repair must also respect daily write quotas so Free users cannot amplify Workers AI spend.
    const blockedRepair = await authed(cookieB, "/v1/index/repair", {
      method: "POST",
    });
    expect(blockedRepair.status).toBe(429);
    expect(((await blockedRepair.json()) as PlanErrorBody).error).toBe(
      "daily_write_limit_exceeded",
    );

    // Purging tenant data must NOT reset daily usage counters to bypass AI quotas.
    const purgeB = await authed(cookieB, "/v1/tenant", {
      method: "DELETE",
      body: JSON.stringify({ confirmTenantId: accountB.workspace.tenantId }),
    });
    expect(purgeB.status).toBe(200);
    const stillOverWrites = await authed(cookieB, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({ content: "Write after purge still blocked" }),
    });
    expect(stillOverWrites.status).toBe(429);
    expect(((await stillOverWrites.json()) as PlanErrorBody).error).toBe(
      "daily_write_limit_exceeded",
    );

    // 9. Promoting User A to Pro via OPENMEMORY_PRO_EMAILS immediately unlocks Pro limits!
    expect(sourceText.length).toBeGreaterThan(1000);
    const promoteRes = await fetch(`${server.baseUrl}/api/__test/pro-email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: emailA, enabled: true }),
    });
    expect(promoteRes.status).toBe(200);

    const proAccount = (await (
      await authed(cookieA, "/v1/account")
    ).json()) as AccountPayload;
    expect(proAccount.plan).toBe("pro");
    expect(proAccount.limits).toEqual(PLAN_LIMITS.pro);

    // Large memory (> 8,000 chars) now succeeds on Pro.
    const largeProMemory = await authed(cookieA, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        content: "p".repeat(PLAN_LIMITS.free.maxMemoryChars + 500),
      }),
    });
    expect(largeProMemory.status).toBe(201);

    // 4th export now succeeds on Pro.
    const proExport = await authed(cookieA, "/v1/exports", {
      method: "POST",
    });
    expect(proExport.status).toBe(201);

    // 4th OAuth client now succeeds on Pro.
    const proClient = await authed(cookieA, "/v1/oauth/clients", {
      method: "POST",
      body: JSON.stringify({
        name: "Pro Client 4",
        redirectUris: ["http://127.0.0.1:41010/callback"],
      }),
    });
    expect(proClient.status).toBe(201);

    // Async queue/workflow ingestion now succeeds on Pro (202 queued).
    const proAsync = await authed(cookieA, "/v1/sources/async", {
      method: "POST",
      body: JSON.stringify({
        title: "Pro async source",
        content: "Async queue/workflow ingestion works on Pro tier.",
      }),
    });
    expect(proAsync.status).toBe(202);
  } finally {
    await server.stop();
  }
}, 120_000);

async function startLocalFixtureWorker() {
  const baseTmp = process.env.TMPDIR || tmpdir();
  const state = await mkdtemp(`${baseTmp}/openmemory-tiers-`);
  const apiDir = resolve(root, "apps/api");
  const wranglerBin = resolve(root, "node_modules/.bin/wrangler");

  await new Promise<void>((resolveMigrate, rejectMigrate) => {
    const migrate = spawn(
      wranglerBin,
      [
        "d1",
        "migrations",
        "apply",
        "openmemory-auth",
        "--local",
        "--persist-to",
        state,
        "--config",
        "wrangler.jsonc",
      ],
      {
        cwd: apiDir,
        env: {
          ...process.env,
          CI: "1",
          NO_COLOR: "1",
          WRANGLER_SEND_METRICS: "false",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    migrate.stdout.on("data", (c) => (out += c));
    migrate.stderr.on("data", (c) => (out += c));
    migrate.once("exit", (code) =>
      code === 0 ? resolveMigrate() : rejectMigrate(new Error(out)),
    );
  });

  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));

  const proc = spawn(
    wranglerBin,
    [
      "dev",
      "test/fixtures/session-worker.js",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      state,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: apiDir,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  proc.stdout.on("data", (chunk) => (output += chunk));
  proc.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise<void>((done) => proc.once("exit", () => done()));
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      await Promise.race([exited, delay(3000)]);
      if (proc.exitCode === null && proc.signalCode === null)
        proc.kill("SIGKILL");
      await exited;
    }
    await rm(state, { recursive: true, force: true });
  };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (proc.exitCode !== null) throw new Error(output);
      try {
        const response = await fetch(`${baseUrl}/health`, {
          signal: AbortSignal.timeout(5000),
        });
        ready = response.status === 200;
        await response.arrayBuffer();
      } catch {
        /* Startup polling. */
      }
      if (ready) break;
      await delay(250);
    }
    if (!ready) throw new Error(`Tiers workerd startup failed: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseUrl, stop };
}
