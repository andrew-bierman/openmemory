import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

type McpServerManifest = {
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

type McpProfileConfig = {
  baseUrl: string;
  serverPath: string;
};

const EXPECTED_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
const EXPECTED_REPOSITORY_URL = "https://github.com/andrew-bierman/openmemory";

const manifestPath = resolve("server.json");
const profilesPath = resolve("config/mcp-client-profiles.json");

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const profiles = JSON.parse(
  await readFile(profilesPath, "utf8"),
) as McpProfileConfig;

assertManifest(manifest);

const expectedBaseUrl = new URL(profiles.baseUrl).origin;
const expectedMcpUrl = new URL(
  profiles.serverPath,
  profiles.baseUrl,
).toString();

assert(
  manifest.$schema === EXPECTED_SCHEMA,
  `server.json $schema must be ${EXPECTED_SCHEMA}.`,
);
assert(
  /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(manifest.name) &&
    manifest.name.length >= 3 &&
    manifest.name.length <= 200,
  "server.json name must use reverse-DNS namespace/server format (3-200 chars).",
);
assert(
  manifest.description.trim().length >= 1 && manifest.description.length <= 100,
  "server.json description must be 1-100 characters.",
);
if (manifest.title !== undefined) {
  assert(
    manifest.title.trim().length >= 1 && manifest.title.length <= 100,
    "server.json title must be 1-100 characters.",
  );
}
assert(
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    manifest.version,
  ),
  "server.json version must be a concrete semantic version without range prefixes.",
);
assert(
  manifest.websiteUrl === expectedBaseUrl,
  `server.json websiteUrl must match ${expectedBaseUrl}.`,
);
assert(
  manifest.repository.source === "github" &&
    manifest.repository.url === EXPECTED_REPOSITORY_URL,
  `server.json repository must point to ${EXPECTED_REPOSITORY_URL} with source "github".`,
);
assert(
  manifest.remotes.some(
    (remote) =>
      remote.type === "streamable-http" && remote.url === expectedMcpUrl,
  ),
  `server.json remotes must include a streamable-http entry for ${expectedMcpUrl}.`,
);

console.log(
  `Validated MCP registry manifest ${manifest.name}@${manifest.version} -> ${expectedMcpUrl}`,
);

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
