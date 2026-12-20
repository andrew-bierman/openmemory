#!/usr/bin/env bun
/**
 * Bulk-import memories into a hosted OpenMemory account over MCP.
 *
 *   bun scripts/memory-import.ts login                 # one-time browser OAuth (PKCE, dynamic client)
 *   bun scripts/memory-import.ts import memories.jsonl # idempotent, resumable
 *   bun scripts/memory-import.ts import memories.jsonl --dry-run
 *   bun scripts/memory-import.ts undo memories.jsonl   # forget everything that import created
 *
 * Each JSONL line: {"content": string, "type"?: MemoryType, "tags"?: string[], "metadata"?: object}
 * Any other fields (importance, observed_at, evidence, ...) are kept in metadata.
 * Credentials live in $OPENMEMORY_CONFIG_DIR (default ~/.config/openmemory), mode 0600.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MEMORY_TYPES = [
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
] as const;
const SCOPE = "openid profile offline_access memory:read memory:write";

export type ImportRecord = {
  content: string;
  type?: (typeof MEMORY_TYPES)[number];
  tags?: string[];
  metadata?: Record<string, unknown>;
};

type Credentials = {
  baseUrl: string;
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
};

const baseUrl = (
  process.env.OPENMEMORY_URL ?? "https://openmemory.biermancollective.com"
).replace(/\/$/, "");
const configDir =
  process.env.OPENMEMORY_CONFIG_DIR ?? join(homedir(), ".config", "openmemory");
const credentialsPath = join(configDir, "credentials.json");

export function parseRecords(text: string): ImportRecord[] {
  return text
    .split("\n")
    .map((line, index) => ({ line: line.trim(), index }))
    .filter(({ line }) => line.length > 0)
    .map(({ line, index }) => {
      const value = JSON.parse(line) as ImportRecord;
      if (typeof value.content !== "string" || !value.content.trim()) {
        throw new Error(
          `line ${index + 1}: content must be a non-empty string`,
        );
      }
      if (value.type && !MEMORY_TYPES.includes(value.type)) {
        throw new Error(`line ${index + 1}: unknown type ${value.type}`);
      }
      if (value.tags && !Array.isArray(value.tags)) {
        throw new Error(`line ${index + 1}: tags must be an array`);
      }
      const { content, type, tags, metadata, ...extra } =
        value as ImportRecord & Record<string, unknown>;
      const merged = Object.keys(extra).length
        ? { ...extra, ...metadata }
        : metadata;
      return { content: content.trim(), type, tags, metadata: merged };
    });
}

export function recordKey(record: ImportRecord) {
  return createHash("sha256")
    .update(record.content.replace(/\s+/g, " ").toLowerCase())
    .digest("hex")
    .slice(0, 32);
}

const base64url = (buffer: Buffer) => buffer.toString("base64url");

async function postForm(path: string, body: Record<string, string>) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok)
    throw new Error(
      `${path} failed (${response.status}): ${JSON.stringify(json)}`,
    );
  return json;
}

function saveCredentials(credentials: Credentials) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(credentialsPath, JSON.stringify(credentials, null, 2), {
    mode: 0o600,
  });
  chmodSync(credentialsPath, 0o600);
}

function tokenCredentials(
  token: Record<string, unknown>,
  clientId: string,
  previous?: Credentials,
): Credentials {
  if (typeof token.access_token !== "string")
    throw new Error("token response had no access_token");
  return {
    baseUrl,
    clientId,
    accessToken: token.access_token,
    refreshToken:
      typeof token.refresh_token === "string"
        ? token.refresh_token
        : previous?.refreshToken,
    expiresAt:
      Date.now() +
      (typeof token.expires_in === "number" ? token.expires_in : 3600) * 1000,
  };
}

async function login() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));
  let resolveCode: (code: string) => void;
  let rejectCode: (error: Error) => void;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env.OPENMEMORY_LOGIN_PORT ?? 0),
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/callback")
        return new Response("not found", { status: 404 });
      const code = url.searchParams.get("code");
      if (url.searchParams.get("state") !== state || !code) {
        rejectCode(
          new Error(
            `authorization failed: ${url.searchParams.get("error") ?? "state mismatch"}`,
          ),
        );
        return new Response(
          "OpenMemory login failed. Return to the terminal.",
          { status: 400 },
        );
      }
      resolveCode(code);
      return new Response("OpenMemory login complete. You can close this tab.");
    },
  });
  const redirectUri = `http://127.0.0.1:${server.port}/callback`;
  try {
    const registration = await fetch(`${baseUrl}/api/auth/oauth2/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        client_name: "OpenMemory import CLI",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: SCOPE,
      }),
    });
    const client = (await registration.json()) as { client_id?: string };
    if (!registration.ok || !client.client_id)
      throw new Error(`client registration failed: ${JSON.stringify(client)}`);

    const authorize = new URL(`${baseUrl}/api/auth/oauth2/authorize`);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${baseUrl}/mcp`,
      prompt: "consent",
    }))
      authorize.searchParams.set(key, value);
    console.log(
      `Open this URL in a browser signed in to OpenMemory:\n\n${authorize}\n\nWaiting for the callback on ${redirectUri} ...`,
    );

    const code = await codePromise;
    const token = await postForm("/api/auth/oauth2/token", {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: `${baseUrl}/mcp`,
    });
    saveCredentials(tokenCredentials(token, client.client_id));
    console.log(
      `Saved credentials to ${credentialsPath}${token.refresh_token ? " (with refresh token)" : ""}.`,
    );
  } finally {
    server.stop(true);
  }
}

async function accessToken() {
  if (process.env.OPENMEMORY_ACCESS_TOKEN)
    return process.env.OPENMEMORY_ACCESS_TOKEN;
  if (!existsSync(credentialsPath))
    throw new Error(
      `no credentials at ${credentialsPath}; run: bun scripts/memory-import.ts login`,
    );
  const credentials = JSON.parse(
    readFileSync(credentialsPath, "utf8"),
  ) as Credentials;
  if (credentials.expiresAt - Date.now() > 120_000)
    return credentials.accessToken;
  if (!credentials.refreshToken)
    throw new Error(
      "access token expired and no refresh token; run login again",
    );
  const token = await postForm("/api/auth/oauth2/token", {
    grant_type: "refresh_token",
    client_id: credentials.clientId,
    refresh_token: credentials.refreshToken,
    resource: `${baseUrl}/mcp`,
  });
  const next = tokenCredentials(token, credentials.clientId, credentials);
  saveCredentials(next);
  return next.accessToken;
}

async function connect() {
  const client = new Client({ name: "openmemory-import", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { authorization: `Bearer ${await accessToken()}` },
      },
    }),
  );
  return client;
}

async function importFile(
  path: string,
  options: { dryRun: boolean; concurrency: number },
) {
  const records = parseRecords(readFileSync(path, "utf8"));
  const statePath = `${path}.imported`;
  const done = new Set(readState(statePath).map((entry) => entry.key));
  const pending = records.filter((record) => !done.has(recordKey(record)));
  console.log(
    `${records.length} records, ${records.length - pending.length} already imported, ${pending.length} to go`,
  );
  if (options.dryRun || !pending.length) return;

  let client = await connect();
  let next = 0;
  let failures = 0;
  const worker = async () => {
    while (next < pending.length) {
      const record = pending[next++];
      for (let attempt = 1; ; attempt++) {
        try {
          const result = await client.callTool({
            name: "remember",
            arguments: {
              content: record.content,
              type: record.type ?? "fact",
              tags: record.tags ?? [],
              metadata: record.metadata ?? {},
            },
          });
          if (result.isError) throw new Error(JSON.stringify(result.content));
          const id = storedId(result.content);
          writeFileSync(
            statePath,
            `${recordKey(record)}${id ? ` ${id}` : ""}\n`,
            {
              flag: "a",
            },
          );
          done.add(recordKey(record));
          if (done.size % 25 === 0)
            console.log(`imported ${done.size}/${records.length}`);
          break;
        } catch (error) {
          if (attempt >= 4) {
            failures++;
            console.error(
              `failed: ${record.content.slice(0, 80)}: ${(error as Error).message}`,
            );
            break;
          }
          if (/401|unauthorized|invalid access token/i.test(String(error)))
            client = await connect();
          await Bun.sleep(500 * 2 ** attempt);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: options.concurrency }, worker));
  await client.close();
  console.log(
    `done: ${done.size}/${records.length} imported, ${failures} failed`,
  );
  if (failures) process.exitCode = 1;
}

export type StateEntry = { key: string; id?: string };

/** State lines are "<content key>[ <memory id>]"; older files hold only the key. */
export function parseState(text: string): StateEntry[] {
  return text
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([key]) => key)
    .map(([key, id]) => (id ? { key, id } : { key }));
}

function readState(path: string) {
  return existsSync(path) ? parseState(readFileSync(path, "utf8")) : [];
}

/** Pull the memory id out of the remember tool's "Stored <id>: ..." reply. */
export function storedId(content: unknown) {
  const text = Array.isArray(content)
    ? content.map((part) => (part as { text?: string }).text ?? "").join("\n")
    : String(content ?? "");
  return text.match(/\bStored (mem_[\w-]+)/)?.[1];
}

/** Forget every memory a previous import of this file created, then drop them from its state. */
async function undoFile(path: string, options: { dryRun: boolean }) {
  const statePath = `${path}.imported`;
  const entries = readState(statePath);
  const withIds = entries.filter((entry) => entry.id);
  console.log(
    `${entries.length} imported, ${withIds.length} with recorded ids to forget` +
      (entries.length > withIds.length
        ? `, ${entries.length - withIds.length} imported before ids were recorded (forget those from the dashboard)`
        : ""),
  );
  if (options.dryRun || !withIds.length) return;
  const client = await connect();
  const forgotten = new Set<string>();
  for (const entry of withIds) {
    const result = await client.callTool({
      name: "forget",
      arguments: { id: entry.id!, reason: `undo import of ${path}` },
    });
    if (!result.isError) forgotten.add(entry.key);
  }
  await client.close();
  const remaining = entries.filter((entry) => !forgotten.has(entry.key));
  writeFileSync(
    statePath,
    remaining
      .map((entry) => [entry.key, entry.id].filter(Boolean).join(" "))
      .join("\n") + (remaining.length ? "\n" : ""),
  );
  console.log(`forgot ${forgotten.size}/${withIds.length}`);
  if (forgotten.size < withIds.length) process.exitCode = 1;
}

if (import.meta.main) {
  const [command, file, ...rest] = process.argv.slice(2);
  const concurrencyFlag = rest.find((arg) => arg.startsWith("--concurrency="));
  if (command === "login") await login();
  else if (command === "import" && file) {
    await importFile(file, {
      dryRun: rest.includes("--dry-run"),
      concurrency: concurrencyFlag ? Number(concurrencyFlag.split("=")[1]) : 4,
    });
  } else if (command === "undo" && file) {
    await undoFile(file, { dryRun: rest.includes("--dry-run") });
  } else {
    console.error(
      "usage: memory-import.ts login | import <file.jsonl> [--dry-run] [--concurrency=N] | undo <file.jsonl> [--dry-run]",
    );
    process.exitCode = 2;
  }
}
