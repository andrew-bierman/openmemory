import { createHash, randomBytes } from "node:crypto";
import { CLI_SCOPE, CliError, type Runtime } from "../types";
import { clean, postForm, replyError, secureBaseUrl } from "./http";
import {
  endpoints,
  finishLogin,
  REFRESH_GRANT,
  registerClient,
  tokenCredentials,
} from "./oauth";
import type { Credentials } from "./store";

const LOGIN_TIMEOUT_MS = 10 * 60_000;

type Callback = { code: string } | { error: string };

function page(text: string, status = 200) {
  return new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      connection: "close",
    },
  });
}

/** Listens on this machine for the redirect that carries `state`. */
function listenForCallback(state: string, port: number) {
  const { promise, resolve } = Promise.withResolvers<Callback>();
  const fetch = (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/callback") return page("Not found", 404);
    // Anything on this machine can call this port. Only the state proves the
    // request belongs to this sign-in, so ignore the rest and keep waiting.
    if (url.searchParams.get("state") !== state)
      return page("This sign-in link is not valid.", 400);
    const code = url.searchParams.get("code");
    if (code) {
      resolve({ code });
      return page(
        "Approved. You can close this tab and return to the terminal.",
      );
    }
    resolve({ error: clean(url.searchParams.get("error") ?? "no code sent") });
    return page("OpenMemory sign-in failed. Return to the terminal.", 400);
  };
  try {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      development: false,
      fetch,
    });
    return { server, callback: promise };
  } catch (error) {
    throw new CliError(
      `Could not listen on 127.0.0.1:${port} (${String((error as { code?: unknown }).code ?? "unknown error")}).`,
    );
  }
}

async function waitForCallback(runtime: Runtime, callback: Promise<Callback>) {
  const deadline = runtime.now() + LOGIN_TIMEOUT_MS;
  while (runtime.now() < deadline) {
    // Short naps, because an abandoned sleep keeps the process alive.
    const result = await Promise.race([callback, runtime.sleep(250)]);
    if (result) return result;
  }
  throw new CliError(
    "Timed out waiting for the browser. Run openmemory login --browser to try again.",
  );
}

/** Signs in through a browser on this machine (authorization code with PKCE). */
export async function loginWithBrowser(
  runtime: Runtime,
  options: { port?: number } = {},
): Promise<Credentials> {
  const baseUrl = secureBaseUrl(runtime);
  const urls = endpoints(baseUrl);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const { server, callback } = listenForCallback(state, options.port ?? 0);
  try {
    const redirectUri = `http://127.0.0.1:${server.port}/callback`;
    const clientId = await registerClient(runtime, urls.register, {
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", REFRESH_GRANT],
      response_types: ["code"],
    });
    const authorize = new URL(urls.authorize);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: CLI_SCOPE,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: urls.resource,
      prompt: "consent",
    }).toString();
    runtime.err("To sign in, open this page in a browser on this machine:");
    runtime.err(`  ${authorize}`);
    runtime.err("Waiting for approval...");

    const result = await waitForCallback(runtime, callback);
    if ("error" in result)
      throw new CliError(
        result.error === "access_denied"
          ? "The sign-in request was denied."
          : `Signing in failed: ${result.error}`,
      );
    // Not retried: the code works once, and a repeat can revoke what it issued.
    const reply = await postForm(runtime, urls.token, {
      grant_type: "authorization_code",
      client_id: clientId,
      code: result.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: urls.resource,
    });
    if (!reply.ok) throw replyError("Signing in", reply);
    return await finishLogin(
      runtime,
      tokenCredentials(runtime, reply, { baseUrl, clientId, scope: CLI_SCOPE }),
    );
  } finally {
    // Let the browser receive its page, then drop whatever is still open.
    await Promise.race([server.stop(), runtime.sleep(250)]);
    await server.stop(true);
  }
}
