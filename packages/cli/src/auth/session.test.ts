import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliError } from "../types";
import {
  type Credentials,
  createTokenProvider,
  credentialsPath,
  logout,
  readCredentials,
} from "./index";
import { finishLogin } from "./oauth";
import { acquireLock, writeCredentials } from "./store";
import {
  BASE_URL,
  credentials,
  fakeFetch,
  type Handler,
  json,
  makeRuntime,
  makeTempDir,
  removeTempDir,
  sequence,
  START,
} from "./testing";

const TOKEN = "/api/auth/oauth2/token";
const REVOKE = "/api/auth/oauth2/revoke";
const EXPIRING = { expiresAt: START + 119_000 };

let root: string;
beforeEach(() => {
  root = makeTempDir();
});
afterEach(() => {
  removeTempDir(root);
});

const rotated: Handler = () =>
  json({
    access_token: "access-new",
    refresh_token: "refresh-new",
    expires_in: 3600,
  });
const invalidGrant: Handler = () => json({ error: "invalid_grant" }, 400);

function setup(
  routes: Record<string, Handler> = {},
  stored: Credentials | undefined = credentials(),
  env: Record<string, string> = {},
) {
  const server = fakeFetch({
    [TOKEN]: rotated,
    [REVOKE]: () => json(null),
    ...routes,
  });
  const fake = makeRuntime({
    configDir: join(root, "config"),
    fetch: server.fetch,
    env,
  });
  if (stored) writeCredentials(fake.runtime, stored);
  return { ...fake, server, token: createTokenProvider(fake.runtime) };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(CliError);
  return (error as CliError).message;
}

describe("stored credentials", () => {
  test("reads the file the import script wrote", () => {
    const { runtime } = setup();
    const { scope: _, ...old } = credentials();
    writeFileSync(credentialsPath(runtime), JSON.stringify(old));
    expect(readCredentials(runtime)).toEqual(old);
    expect(credentialsPath(runtime)).toBe(
      join(runtime.configDir, "credentials.json"),
    );
  });

  test("replaces a loosely protected file with a private one", () => {
    const { runtime } = setup();
    chmodSync(credentialsPath(runtime), 0o644);
    writeCredentials(runtime, credentials({ accessToken: "next" }));
    expect(statSync(credentialsPath(runtime)).mode & 0o777).toBe(0o600);
    expect(readdirSync(runtime.configDir)).toEqual(["credentials.json"]);
  });

  test("a damaged file is reported without quoting it", async () => {
    const { runtime, token } = setup();
    for (const text of ['{"accessToken": "secret-x', '{"a":1}', "null"]) {
      writeFileSync(credentialsPath(runtime), text);
      const message = await failure(token());
      expect(message).toContain("damaged");
      expect(message).not.toContain("secret-x");
    }
  });
});

describe("token provider", () => {
  test("OPENMEMORY_ACCESS_TOKEN wins and is never refreshed", async () => {
    const { token, server } = setup({}, credentials(EXPIRING), {
      OPENMEMORY_ACCESS_TOKEN: "env-secret",
    });
    expect(await token()).toBe("env-secret");
    const message = await failure(token({ rejected: "env-secret" }));
    expect(message).toContain("OPENMEMORY_ACCESS_TOKEN");
    expect(message).not.toContain("env-secret");
    expect(server.calls).toHaveLength(0);
  });

  test("uses the stored token while two minutes remain", async () => {
    const { token, server } = setup(
      {},
      credentials({ expiresAt: START + 121_000 }),
    );
    expect(await token()).toBe("access-old");
    expect(await token({ rejected: "an older token" })).toBe("access-old");
    expect(server.calls).toHaveLength(0);
  });

  test("refreshes near expiry and stores the rotated token", async () => {
    const { runtime, token, server, output } = setup({}, credentials(EXPIRING));
    expect(await token()).toBe("access-new");
    expect(await token()).toBe("access-new");
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toMatchObject({
      redirect: "manual",
      form: {
        grant_type: "refresh_token",
        client_id: "client-1",
        refresh_token: "refresh-old",
        resource: `${BASE_URL}/mcp`,
      },
    });
    expect(readCredentials(runtime)).toEqual(
      credentials({
        accessToken: "access-new",
        refreshToken: "refresh-new",
        expiresAt: START + 3_600_000,
      }),
    );
    expect(statSync(credentialsPath(runtime)).mode & 0o777).toBe(0o600);
    expect(output()).toBe("");
  });

  test("keeps the refresh token when the server does not rotate it", async () => {
    const { runtime, token } = setup(
      { [TOKEN]: () => json({ access_token: "access-new" }) },
      credentials(EXPIRING),
    );
    await token();
    expect(readCredentials(runtime)?.refreshToken).toBe("refresh-old");
  });

  test("concurrent callers share one refresh of a rejected token", async () => {
    const { token, server } = setup({
      [TOKEN]: async (call) => {
        await Bun.sleep(5);
        return rotated(call);
      },
    });
    const tokens = await Promise.all(
      Array.from({ length: 20 }, () => token({ rejected: "access-old" })),
    );
    expect(new Set(tokens)).toEqual(new Set(["access-new"]));
    expect(server.calls).toHaveLength(1);
  });

  test("a caller that joined a refresh does not get its own rejected token", async () => {
    const { token, server } = setup(
      {
        [TOKEN]: sequence(rotated, () =>
          json({ access_token: "access-3", refresh_token: "refresh-3" }),
        ),
      },
      credentials(EXPIRING),
    );
    expect(
      await Promise.all([token(), token({ rejected: "access-new" })]),
    ).toEqual(["access-new", "access-3"]);
    expect(server.calls).toHaveLength(2);
  });

  test("two providers refreshing at once send one request", async () => {
    const { runtime, token, server } = setup({}, credentials(EXPIRING));
    const other = createTokenProvider(runtime);
    expect(await Promise.all([token(), other()])).toEqual([
      "access-new",
      "access-new",
    ]);
    expect(server.calls).toHaveLength(1);
  });

  test("adopts what another process stored when the grant is refused", async () => {
    const setups = setup(
      {
        [TOKEN]: () => {
          writeCredentials(
            setups.runtime,
            credentials({ accessToken: "theirs", refreshToken: "refresh-b" }),
          );
          return json({ error: "invalid_grant" }, 400);
        },
      },
      credentials(EXPIRING),
    );
    expect(await setups.token()).toBe("theirs");
    expect(setups.server.calls).toHaveLength(1);
  });

  test("does not overwrite a sign-in or sign-out made during a refresh", async () => {
    const theirs = credentials({ accessToken: "x", refreshToken: "refresh-b" });
    const setups = setup(
      {
        [TOKEN]: (call) => {
          writeCredentials(setups.runtime, theirs);
          return rotated(call);
        },
      },
      credentials(EXPIRING),
    );
    expect(await setups.token()).toBe("access-new");
    expect(readCredentials(setups.runtime)).toEqual(theirs);
  });

  test("a dead grant asks for a new login and keeps the file", async () => {
    const { runtime, token } = setup(
      { [TOKEN]: invalidGrant },
      credentials(EXPIRING),
    );
    expect(await failure(token())).toContain("Run openmemory login");
    expect(existsSync(credentialsPath(runtime))).toBe(true);
  });

  test("retries passing failures, and keeps the file if they persist", async () => {
    const recovering = setup(
      {
        [TOKEN]: sequence(
          () => Promise.reject(new TypeError("offline")),
          () => json({}, 429, { "retry-after": "7" }),
          rotated,
        ),
      },
      credentials(EXPIRING),
    );
    expect(await recovering.token()).toBe("access-new");
    expect(recovering.sleeps).toEqual([1000, 7000]);

    const failing = setup(
      { [TOKEN]: () => json({}, 503) },
      credentials(EXPIRING),
    );
    expect(await failure(failing.token())).toContain("unavailable");
    expect(failing.server.calls).toHaveLength(3);
    expect(readCredentials(failing.runtime)).toEqual(credentials(EXPIRING));
    // The failed refresh is not remembered.
    await failure(failing.token());
    expect(failing.server.calls).toHaveLength(6);
  });

  test("does not sit out a long Retry-After", async () => {
    const { token, sleeps } = setup(
      { [TOKEN]: () => json({}, 429, { "retry-after": "3600" }) },
      credentials(EXPIRING),
    );
    expect(await failure(token())).toContain("wait 3600s");
    expect(sleeps).toEqual([]);
  });

  test("other refusals are fatal and never quote the token", async () => {
    const { runtime, token } = setup(
      {
        [TOKEN]: () =>
          json(
            { error: "invalid_target", error_description: "no refresh-old" },
            400,
          ),
      },
      credentials(EXPIRING),
    );
    const message = await failure(token());
    expect(message).toContain("invalid_target");
    expect(message).not.toContain("refresh-old");
    expect(readCredentials(runtime)).toEqual(credentials(EXPIRING));
  });

  test("without a refresh token, uses the access token to the end", async () => {
    const { token, advance } = setup(
      {},
      credentials({ ...EXPIRING, refreshToken: undefined }),
    );
    expect(await token()).toBe("access-old");
    advance(120_000);
    expect(await failure(token())).toContain("Run openmemory login");
  });

  test("needs a sign-in, for this server, over a safe connection", async () => {
    const { runtime, token, server } = setup();
    rmSync(credentialsPath(runtime));
    expect(await failure(token())).toContain("not signed in");

    writeCredentials(runtime, credentials({ baseUrl: "https://other.test" }));
    const message = await failure(token({ rejected: "access-old" }));
    expect(message).toContain("https://other.test");
    expect(message).toContain(BASE_URL);

    const plain = createTokenProvider({
      ...runtime,
      baseUrl: "http://memory.test",
      env: { OPENMEMORY_ACCESS_TOKEN: "env-secret" },
    });
    expect(await failure(plain())).toContain("https");
    expect(server.calls).toHaveLength(0);
  });

  test("does not spend the refresh token if the new one cannot be saved", async () => {
    if (process.getuid?.() === 0) return;
    const { runtime, token, server } = setup({}, credentials(EXPIRING));
    chmodSync(runtime.configDir, 0o500);
    try {
      expect(await failure(token())).toContain("not writable");
      expect(server.calls).toHaveLength(0);
    } finally {
      chmodSync(runtime.configDir, 0o700);
    }
  });

  test("separate processes rotate once and never leave a partial file", async () => {
    const used: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const form = new URLSearchParams(await request.text());
        const presented = form.get("refresh_token") ?? "";
        used.push(presented);
        await Bun.sleep(50);
        return presented === "refresh-old" && used.length === 1
          ? json({
              access_token: "access-new",
              refresh_token: "refresh-new",
              expires_in: 3600,
            })
          : json({ error: "invalid_grant" }, 400);
      },
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const configDir = join(root, "shared");
    const { runtime } = makeRuntime({ configDir, baseUrl });
    writeCredentials(runtime, credentials({ baseUrl, expiresAt: 0 }));
    const script = `
      const { createTokenProvider } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
      const token = await createTokenProvider({
        baseUrl: ${JSON.stringify(baseUrl)}, configDir: ${JSON.stringify(configDir)},
        fetch, env: {}, now: Date.now, sleep: Bun.sleep, out() {}, err() {},
      })();
      process.stdout.write(token);`;
    const watch = new AbortController();
    const watcher = (async () => {
      while (!watch.signal.aborted) {
        JSON.parse(readFileSync(credentialsPath(runtime), "utf8"));
        await Bun.sleep(1);
      }
    })();
    try {
      const results = await Promise.all(
        Array.from({ length: 3 }, async () => {
          const child = Bun.spawn([process.execPath, "-e", script], {
            stdout: "pipe",
            stderr: "inherit",
          });
          return await new Response(child.stdout).text();
        }),
      );
      expect(results).toEqual(["access-new", "access-new", "access-new"]);
      expect(used).toEqual(["refresh-old"]);
      expect(readCredentials(runtime)?.refreshToken).toBe("refresh-new");
    } finally {
      watch.abort();
      await watcher;
      await server.stop(true);
    }
  }, 20_000);
});

describe("lock", () => {
  /** Makes the minute-long wait for a lock take a few steps. */
  const impatient = (fake: ReturnType<typeof setup>) => ({
    ...fake.runtime,
    sleep: async (ms: number) => {
      fake.advance(ms * 100);
      await Bun.sleep(0);
    },
  });

  test("a busy lock stops a refresh after a minute", async () => {
    const fake = setup({}, credentials(EXPIRING));
    const { runtime, token, server } = fake;
    const release = await acquireLock(runtime);
    const waiting = createTokenProvider(impatient(fake));
    expect(await failure(waiting())).toContain("Another openmemory process");
    expect(server.calls).toHaveLength(0);
    release?.();
    expect(await token()).toBe("access-new");
  });

  test("dies with its holder", async () => {
    const runtime = impatient(setup());
    const script = `
      const { acquireLock } = await import(${JSON.stringify(join(import.meta.dir, "store.ts"))});
      globalThis.release = await acquireLock({ configDir: ${JSON.stringify(runtime.configDir)}, now: Date.now, sleep: Bun.sleep });
      console.log("held");
      setInterval(() => {}, 1000);`;
    const child = Bun.spawn([process.execPath, "-e", script], {
      stdout: "pipe",
      stderr: "inherit",
    });
    try {
      await child.stdout.getReader().read();
      expect(await acquireLock(runtime)).toBeUndefined();
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
    const release = await acquireLock(runtime);
    expect(release).toBeDefined();
    release?.();
  }, 20_000);
});

describe("signing in again", () => {
  test("revokes the sign-in it replaces, at the server that issued it", async () => {
    const old = credentials({ baseUrl: "https://old.test" });
    const { runtime, server, output } = setup({}, old);
    const next = credentials({ refreshToken: "refresh-next" });
    await finishLogin(runtime, next);
    expect(readCredentials(runtime)).toEqual(next);
    expect(server.calls.map(({ url, form }) => [url, form.token])).toEqual([
      [`https://old.test${REVOKE}`, "refresh-old"],
    ]);
    expect(output()).toBe("");
  });

  test("keeps the new sign-in when the old one cannot be revoked", async () => {
    const { runtime, output } = setup({ [REVOKE]: () => json({}, 500) });
    const next = credentials({ refreshToken: "refresh-next" });
    await finishLogin(runtime, next);
    expect(readCredentials(runtime)).toEqual(next);
    expect(output()).toContain("not revoked");
    expect(output()).not.toContain("refresh-old");
  });
});

describe("logout", () => {
  test("revokes the refresh token and removes the file", async () => {
    const { runtime, server, output } = setup();
    const leftover = `${credentialsPath(runtime)}.1.abc.tmp`;
    writeFileSync(leftover, "{}");
    expect(await logout(runtime)).toEqual({ removed: true, revoked: true });
    expect(server.calls[0]).toMatchObject({
      url: `${BASE_URL}${REVOKE}`,
      redirect: "manual",
      form: {
        token: "refresh-old",
        token_type_hint: "refresh_token",
        client_id: "client-1",
      },
    });
    expect(existsSync(credentialsPath(runtime))).toBe(false);
    expect(existsSync(leftover)).toBe(false);
    expect(output()).toBe("");
    expect(await logout(runtime)).toEqual({ removed: false, revoked: false });
    expect(server.calls).toHaveLength(1);
  });

  test("removes the file and says so when revocation fails", async () => {
    const replies: Handler[] = [
      () => Promise.reject(new TypeError("offline")),
      () => json({}, 500),
      () => json({ error: "bad", error_description: "refresh-old" }, 400),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.test" },
        }),
    ];
    for (const reply of replies) {
      const { runtime, output } = setup({ [REVOKE]: reply });
      expect(await logout(runtime)).toEqual({ removed: true, revoked: false });
      expect(existsSync(credentialsPath(runtime))).toBe(false);
      expect(output()).toContain("not revoked");
      expect(output()).not.toContain("refresh-old");
    }
  });

  test("never sends another server's token, but removes it", async () => {
    const { runtime, server, output } = setup(
      {},
      credentials({ baseUrl: "https://other.test" }),
    );
    expect(await logout(runtime)).toEqual({ removed: true, revoked: false });
    expect(server.calls).toHaveLength(0);
    expect(output()).toContain("https://other.test");
  });

  test("removes damaged credentials", async () => {
    const { runtime } = setup();
    writeFileSync(credentialsPath(runtime), "{");
    expect(await logout(runtime)).toEqual({ removed: true, revoked: false });
  });

  test("works before any sign-in, and leaves the environment token", async () => {
    const { runtime, output } = setup({}, undefined, {
      OPENMEMORY_ACCESS_TOKEN: "env-secret",
    });
    mkdirSync(runtime.configDir, { recursive: true });
    rmSync(credentialsPath(runtime), { force: true });
    expect(await logout(runtime)).toEqual({ removed: false, revoked: false });
    expect(output()).toContain("OPENMEMORY_ACCESS_TOKEN is still set");
    expect(output()).not.toContain("env-secret");
    expect(await createTokenProvider(runtime)()).toBe("env-secret");
  });
});
