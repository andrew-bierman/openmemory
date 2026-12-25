import { hostname } from "node:os";
import { CLI_SCOPE, CliError, type Runtime } from "../types";
import {
  clean,
  postForm,
  postJson,
  type Reply,
  replyError,
  retryTransient,
  secureBaseUrl,
} from "./http";
import {
  acquireLock,
  type Credentials,
  readCredentials,
  writeCredentials,
} from "./store";

export const REFRESH_GRANT = "refresh_token";

export function endpoints(baseUrl: string) {
  return {
    register: `${baseUrl}/api/auth/oauth2/register`,
    authorize: `${baseUrl}/api/auth/oauth2/authorize`,
    token: `${baseUrl}/api/auth/oauth2/token`,
    revoke: `${baseUrl}/api/auth/oauth2/revoke`,
    discovery: `${baseUrl}/.well-known/oauth-authorization-server/api/auth`,
    resource: `${baseUrl}/mcp`,
  };
}

/** Registers this machine as a public client and returns its client ID. */
export async function registerClient(
  runtime: Runtime,
  url: string,
  metadata: Record<string, unknown>,
) {
  // The approval page shows this name, so say which machine is asking.
  const machine = clean(hostname().split(".")[0] ?? "").slice(0, 64);
  const reply = await retryTransient(runtime, () =>
    postJson(runtime, url, {
      client_name: `OpenMemory CLI${machine ? ` on ${machine}` : ""}`,
      token_endpoint_auth_method: "none",
      scope: CLI_SCOPE,
      ...metadata,
    }),
  );
  const clientId = reply.body.client_id;
  if (!reply.ok || typeof clientId !== "string" || !clientId)
    throw replyError("Registering this machine", reply);
  return clientId;
}

export function tokenCredentials(
  runtime: Runtime,
  reply: Reply,
  grant: Pick<Credentials, "baseUrl" | "clientId" | "refreshToken" | "scope">,
): Credentials {
  const { access_token, refresh_token, expires_in, scope } = reply.body;
  if (typeof access_token !== "string" || !access_token)
    throw new CliError("The server's token response had no access token.");
  return {
    baseUrl: grant.baseUrl,
    clientId: grant.clientId,
    accessToken: access_token,
    refreshToken:
      typeof refresh_token === "string" && refresh_token
        ? refresh_token
        : grant.refreshToken,
    expiresAt:
      runtime.now() +
      (typeof expires_in === "number" ? expires_in : 3600) * 1000,
    scope: typeof scope === "string" ? scope : grant.scope,
  };
}

/**
 * Tells the server that issued a sign-in to forget it. Returns why not, if it
 * could not.
 */
export async function revokeCredentials(
  runtime: Runtime,
  credentials: Credentials,
): Promise<string | undefined> {
  if (!credentials.refreshToken) return "it has no refresh token";
  try {
    const issuer = { ...runtime, baseUrl: credentials.baseUrl };
    const reply = await postForm(
      issuer,
      endpoints(secureBaseUrl(issuer)).revoke,
      {
        token: credentials.refreshToken,
        token_type_hint: "refresh_token",
        client_id: credentials.clientId,
      },
    );
    return reply.ok ? undefined : replyError("the request", reply).message;
  } catch (error) {
    if (error instanceof CliError) return error.message;
    throw error;
  }
}

function previousSignIn(runtime: Runtime) {
  try {
    return readCredentials(runtime);
  } catch {
    // Damaged, so there is nothing to revoke.
    return undefined;
  }
}

/** Stores a new sign-in. The command reports the success. */
export async function finishLogin(runtime: Runtime, credentials: Credentials) {
  // Waits out a refresh of the previous sign-in, which would overwrite this one.
  // An approved sign-in is saved even if that never finishes.
  const release = await acquireLock(runtime);
  let previous: Credentials | undefined;
  try {
    previous = previousSignIn(runtime);
    writeCredentials(runtime, credentials);
  } finally {
    release?.();
  }
  if (previous?.refreshToken) {
    const problem = await revokeCredentials(runtime, previous);
    if (problem)
      runtime.err(
        `The previous sign-in was replaced but not revoked on the server: ${problem}`,
      );
  }
  if (!credentials.refreshToken)
    runtime.err(
      "The server gave no refresh token, so you will need to sign in again when this access expires.",
    );
  return credentials;
}
