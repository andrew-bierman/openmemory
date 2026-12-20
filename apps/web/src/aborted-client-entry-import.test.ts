import { describe, expect, test } from "vitest";
import { isAbortedClientEntryImport } from "../e2e/page-errors";

describe("aborted TanStack client entry imports", () => {
  test("ignores the Chromium abort for the Start client entry", () => {
    expect(
      isAbortedClientEntryImport(
        "Failed to fetch dynamically imported module: http://127.0.0.1:54152/@fs/home/runner/work/openmemory/openmemory/node_modules/@tanstack/react-start/dist/plugin/default-entry/client.tsx",
      ),
    ).toBe(true);
  });

  test("keeps real page errors", () => {
    expect(
      isAbortedClientEntryImport(
        "Failed to fetch dynamically imported module: http://127.0.0.1:54152/src/features/brain/brain-graph.tsx",
      ),
    ).toBe(false);
    expect(
      isAbortedClientEntryImport("Cannot read properties of undefined"),
    ).toBe(false);
  });
});
