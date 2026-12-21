import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  const block = /"observability":\s*\{[\s\S]*?\n {2}\},/.exec(raw)?.[0] ?? "";
  return {
    enabled: /"enabled":\s*true/.test(block),
    sampling: /"head_sampling_rate":\s*1\b/.test(block),
    logs: /"logs":\s*\{[^}]*"enabled":\s*true[^}]*"invocation_logs":\s*true[^}]*\}/.test(
      block,
    ),
  };
}

describe("Worker observability", () => {
  test("every manifest keeps all requests and logs", () => {
    for (const manifest of manifests) {
      expect(observability(manifest), manifest).toEqual({
        enabled: true,
        sampling: true,
        logs: true,
      });
    }
  });
});
