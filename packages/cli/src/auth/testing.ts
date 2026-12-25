/** Fakes shared by the auth tests. */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { FetchLike, Runtime } from "../types";
import type { Credentials } from "./store";

export const BASE_URL = "https://memory.test";
export const START = Date.parse("2026-01-01T00:00:00Z");

const FALLBACK = "openmemory-cli-test";

/** A new directory that is never on /tmp, which is memory on some machines. */
export function makeTempDir() {
  const system = realpathSync(tmpdir());
  let root = system;
  if (/^(\/private)?\/tmp(\/|$)/.test(system)) {
    root = join(homedir(), ".cache", FALLBACK);
    mkdirSync(root, { recursive: true });
  }
  return mkdtempSync(join(root, "openmemory-auth-"));
}

export function removeTempDir(path: string) {
  rmSync(path, { recursive: true, force: true });
  const parent = dirname(path);
  if (basename(parent) !== FALLBACK) return;
  try {
    rmdirSync(parent);
  } catch {
    // Another test run is still using it.
  }
}

export type Call = {
  url: string;
  method: string;
  redirect?: string;
  form: Record<string, string>;
  json: Record<string, unknown>;
};

export type Handler = (call: Call) => Response | Promise<Response>;

/** A fetch that records calls and answers by path. */
export function fakeFetch(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = String(input);
    const text = typeof init?.body === "string" ? init.body : "";
    const isJson = text.startsWith("{");
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      redirect: init?.redirect,
      form: isJson ? {} : Object.fromEntries(new URLSearchParams(text)),
      json: isJson ? JSON.parse(text) : {},
    };
    calls.push(call);
    const handler = routes[new URL(url).pathname];
    return handler ? await handler(call) : new Response("", { status: 404 });
  };
  const to = (path: string) =>
    calls.filter((call) => new URL(call.url).pathname === path);
  return { fetch, calls, to };
}

export function json(body: unknown, status = 200, headers = {}) {
  return Response.json(body, { status, headers });
}

/** Answers with each reply in turn, then keeps repeating the last one. */
export function sequence(...replies: Handler[]): Handler {
  let index = 0;
  return (call) => {
    const reply = replies[Math.min(index++, replies.length - 1)];
    if (!reply) throw new Error("sequence needs a reply");
    return reply(call);
  };
}

export function makeRuntime(options: Partial<Runtime> & { configDir: string }) {
  let time = START;
  const sleeps: number[] = [];
  const lines: string[] = [];
  const runtime: Runtime = {
    baseUrl: BASE_URL,
    env: {},
    fetch: () => Promise.reject(new Error("unexpected request")),
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
      await Bun.sleep(0);
    },
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    ...options,
  };
  return {
    runtime,
    sleeps,
    output: () => lines.join("\n"),
    advance: (ms: number) => {
      time += ms;
    },
  };
}

export function credentials(overrides: Partial<Credentials> = {}): Credentials {
  return {
    baseUrl: BASE_URL,
    clientId: "client-1",
    accessToken: "access-old",
    refreshToken: "refresh-old",
    expiresAt: START + 3_600_000,
    scope: "memory:read",
    ...overrides,
  };
}
