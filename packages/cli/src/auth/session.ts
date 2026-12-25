import { accessSync, constants } from "node:fs";
import {
  CliError,
  loginCommand,
  type Runtime,
  type TokenProvider,
} from "../types";
import {
  clean,
  postForm,
  replyError,
  retryTransient,
  secureBaseUrl,
  trimSlashes,
} from "./http";
import {
  endpoints,
  REFRESH_GRANT,
  revokeCredentials,
  tokenCredentials,
} from "./oauth";
import {
  acquireLock,
  type Credentials,
  credentialsPath,
  readCredentials,
  removeCredentials,
  writeCredentials,
} from "./store";

const REFRESH_MARGIN_MS = 120_000;

function belongsTo(credentials: Credentials, baseUrl: string) {
  return (
    URL.canParse(credentials.baseUrl) &&
    trimSlashes(new URL(credentials.baseUrl).href) === baseUrl
  );
}

function requireCredentials(runtime: Runtime, baseUrl: string) {
  const credentials = readCredentials(runtime);
  if (!credentials)
    throw new CliError(`You are not signed in. Run ${loginCommand(baseUrl)}.`);
  if (!belongsTo(credentials, baseUrl))
    throw new CliError(
      `You are signed in to ${clean(credentials.baseUrl)}, not ${baseUrl}. Run ${loginCommand(baseUrl)}, or switch the OpenMemory URL back.`,
    );
  return credentials;
}

function isUsable(
  runtime: Runtime,
  credentials: Credentials,
  rejected?: string,
) {
  if (credentials.accessToken === rejected) return false;
  // Without a refresh token there is nothing to gain by giving up early.
  const margin = credentials.refreshToken ? REFRESH_MARGIN_MS : 0;
  return credentials.expiresAt - runtime.now() > margin;
}

function requireWritable(runtime: Runtime) {
  try {
    accessSync(runtime.configDir, constants.W_OK);
  } catch {
    // The old refresh token dies with the refresh, so losing the new one would
    // end the sign-in.
    throw new CliError(
      `The access token needs refreshing, but ${runtime.configDir} is not writable.`,
    );
  }
}

/** Call with the lock held. */
async function refreshCredentials(
  runtime: Runtime,
  baseUrl: string,
  rejected?: string,
): Promise<string> {
  const urls = endpoints(baseUrl);
  let credentials = requireCredentials(runtime, baseUrl);
  for (;;) {
    // Another process may have refreshed since the caller looked.
    if (isUsable(runtime, credentials, rejected))
      return credentials.accessToken;
    const { clientId, refreshToken } = credentials;
    if (!refreshToken)
      throw new CliError(
        `Your sign-in has expired. Run ${loginCommand(baseUrl)}.`,
      );
    requireWritable(runtime);
    const reply = await retryTransient(runtime, () =>
      postForm(runtime, urls.token, {
        grant_type: REFRESH_GRANT,
        client_id: clientId,
        refresh_token: refreshToken,
        resource: urls.resource,
      }),
    );
    if (reply.ok) {
      const next = tokenCredentials(runtime, reply, credentials);
      // Keep a sign-in or sign-out that happened meanwhile without the lock.
      if (readCredentials(runtime)?.refreshToken === refreshToken)
        writeCredentials(runtime, next);
      return next.accessToken;
    }
    if (reply.error !== "invalid_grant" && reply.error !== "invalid_client")
      throw replyError("Refreshing your sign-in", reply);
    const latest = requireCredentials(runtime, baseUrl);
    if (latest.refreshToken === refreshToken)
      throw new CliError(
        `Your sign-in is no longer valid. Run ${loginCommand(baseUrl)}.`,
      );
    credentials = latest;
  }
}

async function refreshWithLock(
  runtime: Runtime,
  baseUrl: string,
  rejected?: string,
) {
  const release = await acquireLock(runtime);
  if (!release)
    throw new CliError(
      "Another openmemory process is still refreshing the sign-in. Try again shortly.",
    );
  try {
    return await refreshCredentials(runtime, baseUrl, rejected);
  } finally {
    release();
  }
}

export function createTokenProvider(runtime: Runtime): TokenProvider {
  let refreshing: Promise<string> | undefined;
  /** Joins the refresh under way, or starts one. */
  const refresh = (baseUrl: string, rejected?: string) => {
    refreshing ??= refreshWithLock(runtime, baseUrl, rejected).finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };
  return async ({ rejected } = {}) => {
    const baseUrl = secureBaseUrl(runtime);
    const fromEnvironment = runtime.env.OPENMEMORY_ACCESS_TOKEN;
    if (fromEnvironment) {
      if (fromEnvironment === rejected)
        throw new CliError(
          "The server refused OPENMEMORY_ACCESS_TOKEN. Replace it, or unset it and run openmemory login.",
        );
      return fromEnvironment;
    }
    for (;;) {
      const credentials = requireCredentials(runtime, baseUrl);
      if (isUsable(runtime, credentials, rejected))
        return credentials.accessToken;
      const joined = refreshing !== undefined;
      const token = await refresh(baseUrl, rejected);
      // A refresh someone else started may have settled on the token this caller
      // saw refused.
      if (!joined || token !== rejected) return token;
    }
  };
}

/** Removes the stored sign-in, after trying to revoke it on the server. */
export async function logout(
  runtime: Runtime,
): Promise<{ removed: boolean; revoked: boolean }> {
  // Without the lock a refresh in another process could put the file back.
  const release = await acquireLock(runtime);
  let problem: string | undefined;
  let removed: boolean;
  try {
    const credentials = readCredentials(runtime);
    const baseUrl = secureBaseUrl(runtime);
    if (credentials)
      problem = belongsTo(credentials, baseUrl)
        ? await revokeCredentials(runtime, credentials)
        : `it is for ${clean(credentials.baseUrl)}, not ${baseUrl}`;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    problem = error.message;
  } finally {
    try {
      removed = removeCredentials(runtime);
    } finally {
      release?.();
    }
  }
  if (problem)
    runtime.err(
      `Removed ${credentialsPath(runtime)}, but the sign-in was not revoked on the server: ${problem}`,
    );
  if (runtime.env.OPENMEMORY_ACCESS_TOKEN)
    runtime.err(
      "OPENMEMORY_ACCESS_TOKEN is still set, and commands will keep using it.",
    );
  return { removed, revoked: removed && !problem };
}
