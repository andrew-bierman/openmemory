import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  extractMcpRuntimeVersion,
  validateGlamaManifest,
  validateMcpServerManifest,
  validateSelfHostWranglerConfig,
  validateSmitheryManifest,
} from "../../../scripts/mcp-server-manifest-check";

const repoRoot = resolve(import.meta.dirname, "../../..");

describe("marketplace and self-host manifests", () => {
  test("repo manifests pass validation and align with MCP runtime version", () => {
    const serverManifest = JSON.parse(
      readFileSync(resolve(repoRoot, "server.json"), "utf8"),
    );
    const glamaManifest = JSON.parse(
      readFileSync(resolve(repoRoot, "glama.json"), "utf8"),
    );
    const smitheryRaw = readFileSync(
      resolve(repoRoot, "smithery.yaml"),
      "utf8",
    );
    const selfHostRaw = readFileSync(
      resolve(repoRoot, "wrangler.selfhost.jsonc"),
      "utf8",
    );
    const mcpSource = readFileSync(
      resolve(repoRoot, "apps/api/src/mcp.ts"),
      "utf8",
    );
    const changelog = readFileSync(resolve(repoRoot, "CHANGELOG.md"), "utf8");

    const runtimeVersion = extractMcpRuntimeVersion(mcpSource);
    const validatedServer = validateMcpServerManifest(serverManifest, {
      expectedRuntimeVersion: runtimeVersion,
    });
    const validatedGlama = validateGlamaManifest(glamaManifest);
    validateSmitheryManifest(smitheryRaw);
    const validatedSelfHost = validateSelfHostWranglerConfig(
      selfHostRaw,
      JSON.parse(selfHostRaw),
    );

    expect(validatedGlama.maintainers).toContain("andrew-bierman");
    expect(validatedSelfHost.workers_dev).toBe(true);
    expect(changelog).toContain(`## [${validatedServer.version}]`);
  });

  test("rejects server.json version drift against runtime version", () => {
    const serverManifest = JSON.parse(
      readFileSync(resolve(repoRoot, "server.json"), "utf8"),
    );
    expect(() =>
      validateMcpServerManifest(serverManifest, {
        expectedRuntimeVersion: "9.9.9",
      }),
    ).toThrow(/must match MCP_SERVER_VERSION/);
  });

  test("rejects glama.json without maintainer ownership", () => {
    expect(() =>
      validateGlamaManifest({
        $schema: "https://glama.ai/mcp/schemas/server.json",
        maintainers: ["someone-else"],
      }),
    ).toThrow(/maintainers must include andrew-bierman/);
  });

  test("rejects smithery.yaml without http transport", () => {
    expect(() =>
      validateSmitheryManifest("startCommand:\n  type: stdio\n"),
    ).toThrow(/startCommand\.type must be "http"/);
  });

  test("rejects self-host wrangler config with hardcoded production domain or D1 id", () => {
    const validRaw = readFileSync(
      resolve(repoRoot, "wrangler.selfhost.jsonc"),
      "utf8",
    );
    expect(() =>
      validateSelfHostWranglerConfig(
        `${validRaw}\n// openmemory.biermancollective.com`,
        JSON.parse(validRaw),
      ),
    ).toThrow(/must not hardcode production domain/);

    expect(() =>
      validateSelfHostWranglerConfig(
        `${validRaw}\n// c36373fd-bd51-4a56-9d8c-653a72d51fc9`,
        JSON.parse(validRaw),
      ),
    ).toThrow(/production D1 database_id/);

    const withRoutes = {
      ...JSON.parse(validRaw),
      routes: [{ pattern: "example.com", custom_domain: true }],
    };
    expect(() =>
      validateSelfHostWranglerConfig(JSON.stringify(withRoutes), withRoutes),
    ).toThrow(/must not hardcode custom domain routes/);
  });
});
