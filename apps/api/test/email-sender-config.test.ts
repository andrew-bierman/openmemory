import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../../..");

// Deploys read the root manifest while local development reads apps/api, so a
// sender changed in only one of them silently keeps the old address live.
const manifests = [
  "wrangler.jsonc",
  "wrangler.maintenance.jsonc",
  "apps/api/wrangler.jsonc",
];

function senders(manifest: string) {
  const raw = readFileSync(resolve(repoRoot, manifest), "utf8");
  return {
    from: /"EMAIL_FROM":\s*"([^"]+)"/.exec(raw)?.[1],
    allowed: /"allowed_sender_addresses":\s*\["([^"]+)"\]/.exec(raw)?.[1],
  };
}

describe("sign-in sender configuration", () => {
  test("every hosted manifest sends from the same allowed address", () => {
    const expected = senders("wrangler.jsonc").from;
    expect(expected).toBeDefined();
    for (const manifest of manifests) {
      expect(senders(manifest), manifest).toEqual({
        from: expected,
        allowed: expected,
      });
    }
  });
});
