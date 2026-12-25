import { CLI_SCOPE, CliError, type Runtime } from "../types";
import {
  getJson,
  postForm,
  type Reply,
  replyError,
  retryTransient,
  sameOriginUrl,
  secureBaseUrl,
  TransientError,
} from "./http";
import {
  endpoints,
  finishLogin,
  REFRESH_GRANT,
  registerClient,
  tokenCredentials,
} from "./oauth";
import type { Credentials } from "./store";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const DEFAULT_INTERVAL_S = 5;
const DEFAULT_LIFETIME_S = 600;
const MAX_BACKOFF_MS = 60_000;

const unsupported = (baseUrl: string) =>
  new CliError(
    `${baseUrl} does not support device login. Use: openmemory login --browser`,
  );

async function discover(runtime: Runtime, baseUrl: string) {
  const known = endpoints(baseUrl);
  const reply = await retryTransient(runtime, () =>
    getJson(runtime, known.discovery),
  );
  if (reply.status === 404) throw unsupported(baseUrl);
  if (!reply.ok) throw replyError("Reading the server's sign-in setup", reply);
  if (!reply.body.device_authorization_endpoint) throw unsupported(baseUrl);

  const onOrigin = (field: string, fallback?: string) => {
    const url = sameOriginUrl(baseUrl, reply.body[field] ?? fallback);
    if (!url)
      throw new CliError(
        `${baseUrl} lists a ${field} on another origin, so sign-in was refused. Check the OpenMemory URL.`,
      );
    return url.href;
  };
  return {
    register: onOrigin("registration_endpoint", known.register),
    device: onOrigin("device_authorization_endpoint"),
    token: onOrigin("token_endpoint", known.token),
    resource: known.resource,
  };
}

/** ABCD2345 becomes ABCD-2345. */
function groupCode(code: string) {
  return code.replace(/[^A-Za-z0-9]/g, "").replace(/(.{4})(?=.)/g, "$1-");
}

function positiveSeconds(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function readAuthorization(baseUrl: string, reply: Reply) {
  const {
    device_code: deviceCode,
    user_code,
    verification_uri,
    verification_uri_complete,
    expires_in,
    interval,
  } = reply.body;
  const userCode = typeof user_code === "string" ? groupCode(user_code) : "";
  if (typeof deviceCode !== "string" || !deviceCode || !userCode)
    throw new CliError("The server's device login response was incomplete.");
  const page = sameOriginUrl(baseUrl, verification_uri);
  if (!page || page.href.includes(deviceCode))
    throw new CliError(
      `The server sent an approval page that is not on ${new URL(baseUrl).origin}, so sign-in was refused.`,
    );
  const direct = sameOriginUrl(baseUrl, verification_uri_complete);
  return {
    deviceCode,
    userCode,
    page: page.href,
    direct: direct?.href.includes(deviceCode) ? undefined : direct?.href,
    lifetimeMs: positiveSeconds(expires_in, DEFAULT_LIFETIME_S) * 1000,
    intervalMs: positiveSeconds(interval, DEFAULT_INTERVAL_S) * 1000,
  };
}

/** RFC 8628 section 3.5: asks for the token until approval, refusal or expiry. */
async function pollForToken(
  runtime: Runtime,
  options: { deadline: number; intervalMs: number; poll: () => Promise<Reply> },
): Promise<Reply> {
  let { intervalMs } = options;
  let wait = intervalMs;
  let problems = 0;
  let lastProblem = "";
  for (;;) {
    const remaining = options.deadline - runtime.now();
    await runtime.sleep(Math.max(0, Math.min(wait, remaining)));
    if (runtime.now() >= options.deadline)
      throw new CliError(
        `The code expired before it was approved.${lastProblem ? ` ${lastProblem}` : ""} Run openmemory login to get a new one.`,
      );
    try {
      const reply = await options.poll();
      if (reply.ok) return reply;
      problems = 0;
      lastProblem = "";
      if (reply.error === "slow_down") intervalMs += 5000;
      else if (reply.error === "access_denied")
        throw new CliError("The sign-in request was denied.");
      else if (reply.error === "expired_token")
        throw new CliError(
          "The code expired before it was approved. Run openmemory login to get a new one.",
        );
      else if (reply.error !== "authorization_pending")
        throw replyError("Signing in", reply);
      wait = intervalMs;
    } catch (error) {
      if (!(error instanceof TransientError)) throw error;
      if (!problems) runtime.err(`${error.message} Still waiting...`);
      problems++;
      lastProblem = error.message;
      wait = Math.max(
        intervalMs,
        Math.min(intervalMs * 2 ** problems, MAX_BACKOFF_MS),
        error.retryAfterMs ?? 0,
      );
    }
  }
}

/** Signs in by having the person approve a code in a browser on any device. */
export async function loginWithDevice(runtime: Runtime): Promise<Credentials> {
  const baseUrl = secureBaseUrl(runtime);
  const urls = await discover(runtime, baseUrl);
  const clientId = await registerClient(runtime, urls.register, {
    grant_types: [DEVICE_GRANT, REFRESH_GRANT],
    response_types: [],
  });

  const { requestedAt, reply } = await retryTransient(runtime, async () => ({
    requestedAt: runtime.now(),
    reply: await postForm(runtime, urls.device, {
      client_id: clientId,
      scope: CLI_SCOPE,
      resource: urls.resource,
    }),
  }));
  if (reply.status === 404) throw unsupported(baseUrl);
  if (!reply.ok) throw replyError("Requesting a sign-in code", reply);
  const authorization = readAuthorization(baseUrl, reply);

  runtime.err("To sign in, open this page in a browser on any device:");
  runtime.err(`  ${authorization.page}`);
  runtime.err(`and enter the code: ${authorization.userCode}`);
  if (authorization.direct && authorization.direct !== authorization.page)
    runtime.err(`Or open it with the code filled in: ${authorization.direct}`);
  runtime.err("Waiting for approval...");

  const token = await pollForToken(runtime, {
    deadline: requestedAt + authorization.lifetimeMs,
    intervalMs: authorization.intervalMs,
    poll: () =>
      postForm(runtime, urls.token, {
        grant_type: DEVICE_GRANT,
        device_code: authorization.deviceCode,
        client_id: clientId,
        resource: urls.resource,
      }),
  });
  return finishLogin(
    runtime,
    tokenCredentials(runtime, token, { baseUrl, clientId, scope: CLI_SCOPE }),
  );
}
