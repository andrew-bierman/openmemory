import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const repoRoot = new URL("..", import.meta.url).pathname;
const baseTmpRoot =
  process.env.TMPDIR || join(homedir(), ".cache", "openmemory", "tmp");
const testTmpRoot = join(baseTmpRoot, "openmemory-mcp-sdk-smoke");

type ClientProfile = {
  expectedPrompts: string[];
  expectedResources: string[];
  expectedTools: string[];
  id: string;
  userAgent: string;
};

const EXPECTED_PROMPTS = ["context"];
const EXPECTED_RESOURCES = [
  "openmemory://profile",
  "openmemory://recent",
  "openmemory://lenses",
  "openmemory://stats",
];
const EXPECTED_TOOLS = [
  "remember",
  "recall",
  "profile",
  "get_memory",
  "memory_history",
  "neighbors",
  "link_memories",
  "lenses",
  "forget",
  "shared_workspaces",
  "shared_list",
  "shared_read",
  "shared_search",
  "snapshot_list",
  "snapshot_create",
  "dream",
  "dream_list",
];

const profiles: ClientProfile[] = [
  {
    id: "official-typescript-sdk",
    userAgent: "OpenMemory-MCP-SDK-Smoke",
    expectedPrompts: EXPECTED_PROMPTS,
    expectedResources: EXPECTED_RESOURCES,
    expectedTools: EXPECTED_TOOLS,
  },
  {
    id: "mcp-inspector",
    userAgent: "MCP-Inspector/OpenMemory-Smoke",
    expectedPrompts: EXPECTED_PROMPTS,
    expectedResources: EXPECTED_RESOURCES,
    expectedTools: EXPECTED_TOOLS,
  },
  {
    id: "cursor-remote-mcp",
    userAgent: "Cursor/OpenMemory-Smoke",
    expectedPrompts: EXPECTED_PROMPTS,
    expectedResources: EXPECTED_RESOURCES,
    expectedTools: EXPECTED_TOOLS,
  },
  {
    id: "claude-remote-mcp",
    userAgent: "Claude-MCP/OpenMemory-Smoke",
    expectedPrompts: EXPECTED_PROMPTS,
    expectedResources: EXPECTED_RESOURCES,
    expectedTools: EXPECTED_TOOLS,
  },
  {
    id: "chatgpt-connector-mcp",
    userAgent: "ChatGPT-Connector/OpenMemory-Smoke",
    expectedPrompts: EXPECTED_PROMPTS,
    expectedResources: EXPECTED_RESOURCES,
    expectedTools: EXPECTED_TOOLS,
  },
];

const worker = await startWorker();
try {
  for (const profile of profiles) {
    await runSdkSmoke(worker.baseUrl, profile);
  }
} finally {
  await worker.stop();
}

async function runSdkSmoke(baseUrl: string, profile: ClientProfile) {
  const tenantId = `mcp-sdk-${profile.id}-${crypto.randomUUID()}`;
  const transport = new StreamableHTTPClientTransport(
    new URL(`${baseUrl}/mcp`),
    {
      requestInit: {
        headers: {
          "user-agent": profile.userAgent,
          "x-openmemory-user-id": tenantId,
        },
      },
    },
  );
  const client = new Client({
    name: `openmemory-${profile.id}`,
    version: "0.1.0",
  });

  await client.connect(transport);
  try {
    const tools = await client.listTools();
    const toolNames = tools.tools.map((tool) => tool.name);
    for (const tool of profile.expectedTools) {
      assertIncludes(toolNames, tool);
    }
    const resources = await client.listResources();
    const resourceUris = resources.resources.map((resource) => resource.uri);
    for (const resource of profile.expectedResources) {
      assertIncludes(resourceUris, resource);
    }

    const prompts = await client.listPrompts();
    const promptNames = prompts.prompts.map((prompt) => prompt.name);
    for (const prompt of profile.expectedPrompts) {
      assertIncludes(promptNames, prompt);
    }

    await client.callTool({
      name: "remember",
      arguments: {
        content: "MCP SDK smoke confirms OpenMemory streamable HTTP.",
        tags: ["mcp", "sdk"],
        type: "fact",
      },
    });
    const recalled = await client.callTool({
      name: "recall",
      arguments: {
        query: "streamable HTTP SDK smoke",
        limit: 5,
      },
    });
    const recalledText = JSON.stringify(recalled);
    if (!recalledText.includes("streamable HTTP")) {
      throw new Error(
        `Recall result did not include stored memory: ${recalledText}`,
      );
    }

    const profileResource = await client.readResource({
      uri: "openmemory://profile",
    });
    if (!JSON.stringify(profileResource).includes("streamable HTTP")) {
      throw new Error(
        `Profile resource did not include stored memory: ${JSON.stringify(profileResource)}`,
      );
    }

    const recentResource = await client.readResource({
      uri: "openmemory://recent",
    });
    if (!JSON.stringify(recentResource).includes("streamable HTTP")) {
      throw new Error(
        `Recent resource did not include stored memory: ${JSON.stringify(recentResource)}`,
      );
    }

    const contextPrompt = await client.getPrompt({
      name: "context",
      arguments: {
        query: "streamable HTTP SDK smoke",
        limit: "5",
      },
    });
    if (!JSON.stringify(contextPrompt).includes("streamable HTTP")) {
      throw new Error(
        `Context prompt did not include stored memory: ${JSON.stringify(contextPrompt)}`,
      );
    }
  } finally {
    await client.close();
  }
}

function assertIncludes(values: string[], expected: string) {
  if (!values.includes(expected)) {
    throw new Error(`Expected ${expected}; got ${values.join(", ")}`);
  }
}

async function startWorker() {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await startWorkerOnce();
    } catch (error) {
      lastError = error;
      if (!isWranglerAddressInUse(error) || attempt === 3) {
        throw error;
      }
    }
  }

  throw lastError;
}

async function startWorkerOnce() {
  const port = await getAvailablePort();
  const persistTo = join(testTmpRoot, crypto.randomUUID());
  await mkdir(persistTo, { recursive: true });

  const proc = spawn(
    "bun",
    [
      "run",
      "--cwd",
      "apps/api",
      "wrangler",
      "dev",
      "--local",
      "--port",
      String(port),
      "--persist-to",
      persistTo,
    ],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        NO_COLOR: "1",
        OPENMEMORY_RATE_LIMIT_PER_MINUTE: "2000",
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );

  const output: string[] = [];
  collectOutput(proc.stdout, output);
  collectOutput(proc.stderr, output);

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, proc, output);
  } catch (error) {
    await stopWorker(proc, persistTo);
    throw error;
  }

  return {
    baseUrl,
    stop: () => stopWorker(proc, persistTo),
  };
}

async function stopWorker(
  proc: ChildProcessWithoutNullStreams,
  persistTo: string,
) {
  proc.kill("SIGTERM");
  await Promise.race([waitForExit(proc), sleep(3_000)]);
  if (proc.exitCode === null) {
    proc.kill("SIGKILL");
    await waitForExit(proc);
  }
  await rm(persistTo, { force: true, recursive: true });
}

function isWranglerAddressInUse(error: unknown) {
  return (
    error instanceof Error && error.message.includes("Address already in use")
  );
}

async function waitForHealth(
  baseUrl: string,
  proc: ChildProcessWithoutNullStreams,
  output: string[],
) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 30_000) {
    if (proc.exitCode !== null) {
      throw new Error(`Wrangler exited early:\n${output.join("")}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) {
        return;
      }
    } catch {
      // Keep polling until Wrangler binds the randomized port.
    }

    await sleep(250);
  }

  throw new Error(`Timed out waiting for Wrangler:\n${output.join("")}`);
}

async function getAvailablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate local port")));
        return;
      }

      const selectedPort = address.port;
      server.close(() => resolve(selectedPort));
    });
  });
}

async function collectOutput(
  stream: NodeJS.ReadableStream | null,
  output: string[],
) {
  if (!stream) {
    return;
  }

  stream.on("data", (chunk) => output.push(String(chunk)));
}

function waitForExit(proc: ChildProcessWithoutNullStreams) {
  if (proc.exitCode !== null) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
