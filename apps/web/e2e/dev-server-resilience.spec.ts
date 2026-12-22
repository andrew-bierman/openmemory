import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const API_URL = "http://127.0.0.1:54150";
const LOAD_SECONDS = 15;
const CONCURRENCY = 6;
const MID_UPLOAD_ABORTS = 12;

// Wrangler 4.116 — the version apps/api pins for dev and deploy — treats a
// dropped connection between its dev proxy and the user worker as fatal: it
// prints an empty `✘ [ERROR]`, exits, and every later request fails with
// ERR_CONNECTION_REFUSED (cloudflare/workers-sdk#15203). Browsers abort
// in-flight requests whenever they navigate away, so the local E2E suite used
// to lose its dev server mid-run. Wrangler stopped exiting on a dropped
// internal connection in 4.129.1, and the E2E dev server now pins a version
// that has that fix (scripts/playwright-local-api-server.sh).

// The pin is the deterministic guard: the death is a race, and no synthetic
// load reproduced it reliably while this was investigated. This fails if the
// E2E dev server ever goes back to a Wrangler that exits on that drop.
test("E2E dev server pins a Wrangler that survives a dropped proxy connection", async () => {
  const script = await readFile(
    resolve(
      import.meta.dirname,
      "../../../scripts/playwright-local-api-server.sh",
    ),
    "utf8",
  );
  const version = script.match(/^WRANGLER_VERSION="([^"]+)"/m)?.[1];
  expect(
    version,
    "the E2E dev server pins an explicit Wrangler version",
  ).toBeTruthy();

  const [major, minor] = String(version).split(".").map(Number);
  const survivesDroppedConnections = major > 4 || (major === 4 && minor >= 129);
  expect(
    survivesDroppedConnections,
    `Wrangler ${version} exits when its dev proxy loses the connection to the user worker`,
  ).toBe(true);
});

// The runtime check. It drives the three ways a client goes away — before the
// response starts, while the response body is streaming, and while its own
// request body is still uploading — and asserts the dev server keeps
// answering. It never retries and never tolerates a dead server: the first
// refused connection ends the load and fails the test. Every target is
// side-effect free, so the load cannot disturb the specs that run after it.
// Only two things count as failures: a response the proxy answered after it
// lost its internal connection, and a connection the dev server refused.
test("dev server survives aborted requests", async () => {
  const droppedConnections: string[] = [];
  const connectionFailures: string[] = [];
  const deadline = Date.now() + LOAD_SECONDS * 1000;
  let sent = 0;
  let stop = false;

  function recordFailure(label: string, error: unknown) {
    connectionFailures.push(
      `${label}: ${String((error as Error)?.message ?? error)}`,
    );
    stop = true;
  }

  function recordDropped(label: string, body: string) {
    droppedConnections.push(`${label}: ${body.slice(0, 120)}`);
    stop = true;
  }

  // Server-rendered routes are the slow ones, so an abort lands while the
  // worker is still answering.
  const targets = [
    () => ({ path: "/", init: {} as RequestInit }),
    () => ({ path: "/brain", init: {} as RequestInit }),
    () => ({ path: "/login", init: {} as RequestInit }),
    () => ({ path: "/health", init: {} as RequestInit }),
    () => ({
      path: "/health",
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ probe: crypto.randomUUID() }),
      } as RequestInit,
    }),
    () => ({ path: "/v1/account", init: {} as RequestInit }),
  ];

  async function shot() {
    const { path, init } = targets[sent++ % targets.length]();
    // 0 reads the whole response, 1 aborts before it starts, 2 aborts while
    // the body is streaming.
    const mode = sent % 3;
    const controller = new AbortController();
    const timer =
      mode === 1
        ? setTimeout(() => controller.abort(), 5 + Math.random() * 120)
        : undefined;
    const label = `${init.method ?? "GET"} ${path}`;
    try {
      const response = await fetch(`${API_URL}${path}`, {
        ...init,
        signal: controller.signal,
      });
      const reader = mode === 2 ? response.body?.getReader() : undefined;
      if (reader) {
        const first = await reader.read();
        const head = new TextDecoder().decode(first.value ?? new Uint8Array());
        if (head.includes("Network connection lost.")) {
          recordDropped(label, head);
        }
        controller.abort();
        try {
          await reader.read();
        } catch {
          // Expected: this client is the one that went away.
        }
        return;
      }
      const body = await response.text();
      if (body.includes("Network connection lost.")) recordDropped(label, body);
    } catch (error) {
      if (mode === 0 || (error as Error).name !== "AbortError") {
        recordFailure(label, error);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function midUploadAbort() {
    let pushed = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(streamController) {
        if (pushed++ < 8) {
          streamController.enqueue(chunk);
          return undefined;
        }
        // Never closes: the client goes away while the body is still uploading.
        return new Promise<void>(() => {});
      },
    });
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
      signal: AbortSignal.timeout(25),
    };
    const label = "POST /health (aborted mid-upload)";
    try {
      const response = await fetch(`${API_URL}/health`, init);
      const text = await response.text();
      if (text.includes("Network connection lost.")) recordDropped(label, text);
    } catch (error) {
      // This client is the one that went away: a timeout signal rejects with
      // TimeoutError, an explicit abort with AbortError. Anything else — a
      // refused connection above all — still fails the test.
      const name = (error as Error)?.name;
      if (name !== "TimeoutError" && name !== "AbortError") {
        recordFailure(label, error);
      }
    }
  }

  async function loop() {
    while (Date.now() < deadline) {
      if (stop) break;
      await shot();
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 40));
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, loop));

  for (let i = 0; i < MID_UPLOAD_ABORTS; i += 1) {
    if (stop) break;
    await midUploadAbort();
    await new Promise((resolve) => setTimeout(resolve, 40));
  }

  expect(
    droppedConnections,
    "requests answered after the dev server dropped its internal connection",
  ).toEqual([]);
  expect(connectionFailures, "requests the dev server refused").toEqual([]);

  const health = await fetch(`${API_URL}/health`);
  expect(health.status).toBe(200);
  const account = await fetch(`${API_URL}/v1/account`, {
    headers: { accept: "application/json" },
  });
  expect(account.status).toBe(401);
});
