import { expect, test } from "vitest";
import type { Env } from "../src/env";
import { deleteTenantExports, exportCleanupFailed } from "../src/export-storage";

function envWithExports(keys: string[], deleteFailures: number) {
  const objects = new Set(keys);
  let failuresLeft = deleteFailures;
  const env = {
    MEMORY_EXPORTS: {
      async list({ prefix }: { prefix: string }) {
        return {
          objects: [...objects]
            .filter((key) => key.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        };
      },
      async delete(targets: string[]) {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error("r2 unavailable");
        }
        for (const key of targets) objects.delete(key);
      },
    },
  } as unknown as Env;
  return { env, objects };
}

test("a failed export delete is reported as failed and a retry finishes it", async () => {
  const { env, objects } = envWithExports(
    ["user-a/exports/one.json", "user-a/exports/two.json", "user-b/exports/x"],
    1,
  );

  const failed = await deleteTenantExports(env, "user-a");
  expect(failed).toMatchObject({
    attempted: 2,
    deleted: 0,
    failed: 2,
    error: "r2 unavailable",
  });
  expect(exportCleanupFailed(failed)).toBe(true);
  expect(objects.size).toBe(3);

  const retried = await deleteTenantExports(env, "user-a");
  expect(retried).toMatchObject({ attempted: 2, deleted: 2, failed: 0 });
  expect(exportCleanupFailed(retried)).toBe(false);
  expect([...objects]).toEqual(["user-b/exports/x"]);
});

test("a cleanup that could not list anything still counts as failed", async () => {
  const env = {
    MEMORY_EXPORTS: {
      async list() {
        throw new Error("r2 list unavailable");
      },
    },
  } as unknown as Env;

  expect(exportCleanupFailed(await deleteTenantExports(env, "user-a"))).toBe(
    true,
  );
});

test("a clean or absent cleanup result does not block account deletion", async () => {
  expect(exportCleanupFailed(undefined)).toBe(false);
  expect(
    exportCleanupFailed(await deleteTenantExports({} as Env, "user-a")),
  ).toBe(false);
});
