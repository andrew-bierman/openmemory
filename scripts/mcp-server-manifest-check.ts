import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type McpServerManifest = {
  $schema: string;
  description: string;
  name: string;
  remotes: Array<{
    type: string;
    url: string;
  }>;
  repository: {
    id?: string;
    source: string;
    url: string;
  };
  title?: string;
  version: string;
  websiteUrl?: string;
};

export type GlamaManifest = {
  $schema: string;
  maintainers: string[];
};

export type SelfHostWranglerConfig = {
  ai?: { binding?: string };
  analytics_engine_datasets?: Array<{ binding?: string }>;
  assets?: { directory?: string; run_worker_first?: string[] };
  d1_databases?: Array<{ binding?: string; database_id?: string }>;
  durable_objects?: {
    bindings?: Array<{ class_name?: string; name?: string }>;
  };
  main?: string;
  name?: string;
  queues?: {
    consumers?: Array<{ queue?: string }>;
    producers?: Array<{ binding?: string }>;
  };
  r2_buckets?: Array<{ binding?: string }>;
  routes?: unknown[];
  send_email?: unknown[];
  vars?: Record<string, string>;
  vectorize?: Array<{ binding?: string }>;
  workers_dev?: boolean;
  workflows?: Array<{ binding?: string }>;
};

export const EXPECTED_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
export const EXPECTED_GLAMA_SCHEMA = "https://glama.ai/mcp/schemas/server.json";
export const EXPECTED_REPOSITORY_URL =
  "https://github.com/andrew-bierman/openmemory";
export const EXPECTED_BASE_URL = "https://openmemory.biermancollective.com";
export const EXPECTED_SERVER_PATH = "/mcp";
export const EXPECTED_MAINTAINER = "andrew-bierman";
const PRODUCTION_HOST = "biermancollective.com";
const PRODUCTION_D1_ID = "c36373fd-bd51-4a56-9d8c-653a72d51fc9";

export function validateMcpServerManifest(
  value: unknown,
  options?: { expectedRuntimeVersion?: string },
): McpServerManifest {
  assertManifest(value);
  const expectedBaseUrl = new URL(EXPECTED_BASE_URL).origin;
  const expectedMcpUrl = new URL(
    EXPECTED_SERVER_PATH,
    EXPECTED_BASE_URL,
  ).toString();

  assert(
    value.$schema === EXPECTED_SCHEMA,
    `server.json $schema must be ${EXPECTED_SCHEMA}.`,
  );
  assert(
    /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(value.name) &&
      value.name.length >= 3 &&
      value.name.length <= 200,
    "server.json name must use reverse-DNS namespace/server format (3-200 chars).",
  );
  assert(
    value.description.trim().length >= 1 && value.description.length <= 100,
    "server.json description must be 1-100 characters.",
  );
  if (value.title !== undefined) {
    assert(
      value.title.trim().length >= 1 && value.title.length <= 100,
      "server.json title must be 1-100 characters.",
    );
  }
  assert(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
      value.version,
    ),
    "server.json version must be a concrete semantic version without range prefixes.",
  );
  if (options?.expectedRuntimeVersion !== undefined) {
    assert(
      value.version === options.expectedRuntimeVersion,
      `server.json version (${value.version}) must match MCP_SERVER_VERSION (${options.expectedRuntimeVersion}).`,
    );
  }
  assert(
    value.websiteUrl === expectedBaseUrl,
    `server.json websiteUrl must match ${expectedBaseUrl}.`,
  );
  assert(
    value.repository.source === "github" &&
      value.repository.url === EXPECTED_REPOSITORY_URL,
    `server.json repository must point to ${EXPECTED_REPOSITORY_URL} with source "github".`,
  );
  assert(
    value.remotes.some(
      (remote) =>
        remote.type === "streamable-http" && remote.url === expectedMcpUrl,
    ),
    `server.json remotes must include a streamable-http entry for ${expectedMcpUrl}.`,
  );

  return value;
}

export function validateGlamaManifest(value: unknown): GlamaManifest {
  assert(
    typeof value === "object" && value !== null,
    "glama.json must be a JSON object.",
  );
  const candidate = value as Partial<GlamaManifest>;
  assert(
    candidate.$schema === EXPECTED_GLAMA_SCHEMA,
    `glama.json $schema must be ${EXPECTED_GLAMA_SCHEMA}.`,
  );
  assert(
    Array.isArray(candidate.maintainers) &&
      candidate.maintainers.length > 0 &&
      candidate.maintainers.every(
        (entry) => typeof entry === "string" && entry.trim().length > 0,
      ),
    "glama.json maintainers must be a non-empty string array.",
  );
  assert(
    candidate.maintainers.includes(EXPECTED_MAINTAINER),
    `glama.json maintainers must include ${EXPECTED_MAINTAINER}.`,
  );
  return candidate as GlamaManifest;
}

export function validateSmitheryManifest(rawYaml: string): void {
  assert(
    /^\s*startCommand\s*:/m.test(rawYaml),
    "smithery.yaml must define startCommand.",
  );
  assert(
    /^\s+type\s*:\s*["']?http["']?\s*$/m.test(rawYaml),
    'smithery.yaml startCommand.type must be "http".',
  );
  assert(
    /^\s+configSchema\s*:/m.test(rawYaml),
    "smithery.yaml must define startCommand.configSchema.",
  );
}

export function validateSelfHostWranglerConfig(
  rawText: string,
  parsed: unknown,
): SelfHostWranglerConfig {
  assert(
    !rawText.includes(PRODUCTION_HOST),
    `wrangler.selfhost.jsonc must not hardcode production domain ${PRODUCTION_HOST}.`,
  );
  assert(
    !rawText.includes(PRODUCTION_D1_ID),
    "wrangler.selfhost.jsonc must not embed the hosted production D1 database_id.",
  );
  assert(
    typeof parsed === "object" && parsed !== null,
    "wrangler.selfhost.jsonc must parse to an object.",
  );
  const config = parsed as SelfHostWranglerConfig;
  assert(
    config.workers_dev === true,
    "wrangler.selfhost.jsonc must enable workers_dev for out-of-the-box self-hosting.",
  );
  assert(
    config.routes === undefined || config.routes.length === 0,
    "wrangler.selfhost.jsonc must not hardcode custom domain routes.",
  );
  assert(
    config.send_email === undefined || config.send_email.length === 0,
    "wrangler.selfhost.jsonc must not hardcode account-specific send_email bindings.",
  );
  assert(
    config.durable_objects?.bindings?.some(
      (binding) =>
        binding.name === "MEMORY_GRAPHS" &&
        binding.class_name === "MemoryGraph",
    ),
    "wrangler.selfhost.jsonc must bind MEMORY_GRAPHS Durable Object.",
  );
  assert(
    config.d1_databases?.some((db) => db.binding === "AUTH_DB"),
    "wrangler.selfhost.jsonc must bind AUTH_DB D1 database.",
  );
  assert(
    config.vectorize?.some((index) => index.binding === "MEMORY_VECTORS"),
    "wrangler.selfhost.jsonc must bind MEMORY_VECTORS Vectorize index.",
  );
  assert(
    config.r2_buckets?.some((bucket) => bucket.binding === "MEMORY_EXPORTS"),
    "wrangler.selfhost.jsonc must bind MEMORY_EXPORTS R2 bucket.",
  );
  assert(
    config.ai?.binding === "AI",
    "wrangler.selfhost.jsonc must bind Workers AI.",
  );
  assert(
    config.assets?.directory === "./apps/web/dist/client",
    "wrangler.selfhost.jsonc must serve ./apps/web/dist/client assets.",
  );
  return config;
}

export function extractMcpRuntimeVersion(mcpSource: string): string {
  const match = mcpSource.match(
    /export const MCP_SERVER_VERSION\s*=\s*"([^"]+)"/,
  );
  assert(
    match?.[1],
    "apps/api/src/mcp.ts must export MCP_SERVER_VERSION string literal.",
  );
  return match[1];
}

function assertManifest(value: unknown): asserts value is McpServerManifest {
  assert(
    typeof value === "object" && value !== null,
    "server.json must be a JSON object.",
  );
  const candidate = value as Partial<McpServerManifest>;
  assert(typeof candidate.$schema === "string", "$schema is required.");
  assert(typeof candidate.name === "string", "name is required.");
  assert(typeof candidate.description === "string", "description is required.");
  assert(typeof candidate.version === "string", "version is required.");
  assert(
    typeof candidate.repository === "object" && candidate.repository !== null,
    "repository is required.",
  );
  assert(
    typeof candidate.repository.url === "string",
    "repository.url is required.",
  );
  assert(
    typeof candidate.repository.source === "string",
    "repository.source is required.",
  );
  assert(
    Array.isArray(candidate.remotes) && candidate.remotes.length > 0,
    "remotes must be a non-empty array.",
  );
  for (const remote of candidate.remotes) {
    assert(
      typeof remote === "object" && remote !== null,
      "Each remote must be an object.",
    );
    assert(typeof remote.type === "string", "remote.type is required.");
    assert(typeof remote.url === "string", "remote.url is required.");
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function runCli() {
  const [manifestRaw, glamaRaw, smitheryRaw, selfHostRaw, mcpSource] =
    await Promise.all([
      readFile(resolve("server.json"), "utf8"),
      readFile(resolve("glama.json"), "utf8"),
      readFile(resolve("smithery.yaml"), "utf8"),
      readFile(resolve("wrangler.selfhost.jsonc"), "utf8"),
      readFile(resolve("apps/api/src/mcp.ts"), "utf8"),
    ]);

  const runtimeVersion = extractMcpRuntimeVersion(mcpSource);
  const manifest = validateMcpServerManifest(JSON.parse(manifestRaw), {
    expectedRuntimeVersion: runtimeVersion,
  });
  const glama = validateGlamaManifest(JSON.parse(glamaRaw));
  validateSmitheryManifest(smitheryRaw);
  validateSelfHostWranglerConfig(selfHostRaw, JSON.parse(selfHostRaw));

  const expectedMcpUrl = new URL(
    EXPECTED_SERVER_PATH,
    EXPECTED_BASE_URL,
  ).toString();
  console.log(
    `Validated MCP registry (${manifest.name}@${manifest.version} -> ${expectedMcpUrl}), Glama (${glama.maintainers.join(",")}), Smithery, and self-host Wrangler manifests.`,
  );
}

if (import.meta.main) {
  await runCli();
}
