import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliError, type Runtime } from "../types";
import {
  acquireLock,
  credentialsPath,
  readCredentials,
  removeCredentials,
  writeCredentials,
  type Credentials,
} from "./store";

const tempDirs: string[] = [];

function makeRuntime(): Runtime {
  const base = join(
    process.env.TMPDIR ??
      join(process.env.HOME ?? ".", ".cache", "cos-openmemory-qa", "tmp"),
  );
  mkdirSync(base, { recursive: true });
  const configDir = mkdtempSync(join(base, "om-store-"));
  tempDirs.push(configDir);
  let now = 1_700_000_000_000;
  return {
    baseUrl: "https://api.example.com",
    configDir,
    fetch: globalThis.fetch,
    env: {},
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    out: () => {},
    err: () => {},
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("auth/store", () => {
  test("readCredentials returns undefined when absent and round-trips valid credentials", () => {
    const runtime = makeRuntime();
    expect(readCredentials(runtime)).toBeUndefined();

    const creds: Credentials = {
      baseUrl: "https://api.example.com",
      clientId: "cli-client",
      accessToken: "tok-abc",
      refreshToken: "ref-xyz",
      expiresAt: 1_800_000_000_000,
      scope: "read write",
    };
    writeCredentials(runtime, creds);
    expect(readCredentials(runtime)).toEqual(creds);
  });

  test("readCredentials rejects damaged JSON and invalid field types without leaking file contents", () => {
    const runtime = makeRuntime();
    const path = credentialsPath(runtime);

    writeFileSync(path, '{"accessToken":"SUPER_SECRET_LEAK"', "utf8");
    expect(() => readCredentials(runtime)).toThrow(CliError);
    try {
      readCredentials(runtime);
    } catch (error) {
      expect((error as Error).message).not.toContain("SUPER_SECRET_LEAK");
    }

    // Non-string scope is rejected as damaged.
    writeFileSync(
      path,
      JSON.stringify({
        baseUrl: "https://api.example.com",
        clientId: "cli",
        accessToken: "tok",
        expiresAt: 1_800_000_000_000,
        scope: 123,
      }),
      "utf8",
    );
    expect(() => readCredentials(runtime)).toThrow(/is damaged/);
  });

  test("removeCredentials deletes credentials and stale temporary token files", () => {
    const runtime = makeRuntime();
    const staleTmp = join(
      runtime.configDir,
      "credentials.json.99999.abcdef.tmp",
    );
    writeFileSync(staleTmp, '{"accessToken":"stale"}', "utf8");
    expect(removeCredentials(runtime)).toBe(false);
    expect(existsSync(staleTmp)).toBe(false);

    writeCredentials(runtime, {
      baseUrl: "https://api.example.com",
      clientId: "cli",
      accessToken: "tok",
      expiresAt: 1_800_000_000_000,
    });
    expect(removeCredentials(runtime)).toBe(true);
    expect(readCredentials(runtime)).toBeUndefined();
  });

  test("acquireLock acquires and releases cleanly", async () => {
    const runtime = makeRuntime();
    const release = await acquireLock(runtime);
    expect(release).toBeDefined();
    release?.();
  });
});
