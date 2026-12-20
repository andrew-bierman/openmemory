import { rm } from "node:fs/promises";
import { resolve } from "node:path";

export default async function globalTeardown() {
  const stateDir = resolve(
    import.meta.dirname,
    "../apps/api/.tmp/playwright-state-local",
  );
  await rm(stateDir, { force: true, recursive: true });
}
