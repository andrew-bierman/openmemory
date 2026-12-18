import { describe, test } from "vitest";
import { runUnauthenticatedContract } from "./live-contract";

const runLiveContract = process.env.OPENMEMORY_LIVE_CONTRACT === "true";
const baseUrl =
  process.env.OPENMEMORY_LIVE_BASE_URL ??
  "https://openmemory-api.abbierman101.workers.dev";

describe.runIf(runLiveContract)("live unauthenticated QA contract", () => {
  test("verifies O1-O7, CORS allowlist, security headers, and 401 before validation", async () => {
    await runUnauthenticatedContract(baseUrl, { isLocal: false });
  }, 60_000);
});
