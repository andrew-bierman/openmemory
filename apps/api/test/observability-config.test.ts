import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../../..");

// Without this, a failing OAuth client or sign-in leaves nothing to read: the
// Worker's requests and console output are not kept anywhere.
const manifests = [
  "wrangler.jsonc",
  "wrangler.maintenance.jsonc",
  "apps/api/wrangler.jsonc",
];

function observability(manifest: string) {
  const raw = readFileSync(resolve(repoRoot, manifest), "utf8");
  const { config, error } = ts.parseConfigFileTextToJson(manifest, raw);
  expect(error, manifest).toBeUndefined();
  return config.observability;
}

describe("Worker observability", () => {
  test("every manifest keeps all requests and logs", () => {
    for (const manifest of manifests) {
      expect(observability(manifest), manifest).toMatchObject({
        enabled: true,
        head_sampling_rate: 1,
        logs: { enabled: true, invocation_logs: true },
      });
    }
  });
});
