import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const LOAD_SECONDS = 20;
const CONCURRENCY = 6;
const MID_UPLOAD_ABORTS = 12;

// The local E2E dev server used to die mid-suite. Wrangler 4.116 — the version
// apps/api pins for dev and deploy — treats a dropped connection between its
// dev proxy and the user worker as fatal: it prints an empty `✘ [ERROR]`,
// exits, and every later request fails with ERR_CONNECTION_REFUSED
// (cloudflare/workers-sdk#15203). Browsers abort in-flight requests whenever
// they navigate away, and a client that goes away mid-upload is a documented
// trigger, so the suite trips it. The E2E dev server now runs a Wrangler that
// survives those drops (scripts/playwright-local-api-server.sh).
//
// This drives both abort patterns for a fixed budget and asserts the dev
// server keeps answering. It never retries and never tolerates a dead server:
// the first refused connection ends the load and fails the test. Every target
// is side-effect free, so the load cannot disturb the specs that run after it.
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

  const targets = [
    () => ({ path: "/", init: {} as RequestInit }),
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
    const abort = sent % 2 === 0;
    const controller = new AbortController();
    const timer = abort
      ? setTimeout(() => controller.abort(), 5 + Math.random() * 120)
      : undefined;
    const label = `${init.method ?? "GET"} ${path}`;
    try {
      const response = await fetch(`${API_URL}${path}`, {
        ...init,
        signal: controller.signal,
      });
      const body = await response.text();
      if (body.includes("Network connection lost.")) recordDropped(label, body);
    } catch (error) {
      if (!abort || (error as Error).name !== "AbortError") {
        recordFailure(label, error);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function midUploadAbort() {
    const controller = new AbortController();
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
    const timer = setTimeout(() => controller.abort(), 25);
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
      signal: controller.signal,
    };
    const label = "POST /health (aborted mid-upload)";
    try {
      const response = await fetch(`${API_URL}/health`, init);
      const text = await response.text();
      if (text.includes("Network connection lost.")) recordDropped(label, text);
    } catch (error) {
      if ((error as Error).name !== "AbortError") recordFailure(label, error);
    } finally {
      clearTimeout(timer);
    }
  }

  async function loop() {
    while (!stop && Date.now() < deadline) {
      await shot();
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 40));
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, loop));

  for (let i = 0; i < MID_UPLOAD_ABORTS && !stop; i += 1) {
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
