import { stripVTControlCharacters } from "node:util";
import { CliError, type Runtime } from "../types";

const REQUEST_TIMEOUT_MS = 30_000;
/** Longest Retry-After worth sitting out before handing the error back. */
const MAX_RETRY_WAIT_MS = 60_000;

/** The server was unreachable or overloaded: the same request may work later. */
export class TransientError extends CliError {
  constructor(
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export type Reply = {
  ok: boolean;
  status: number;
  /** May hold tokens, so never print it. */
  body: Record<string, unknown>;
  /** OAuth error code and description, safe to print. */
  error?: string;
  description?: string;
};

/** Makes server-provided text safe for a terminal, on one line. */
export function clean(text: string) {
  return stripVTControlCharacters(text)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, 300);
}

function parseUrl(value: unknown) {
  return typeof value === "string" && URL.canParse(value)
    ? new URL(value)
    : undefined;
}

function isLoopback(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname)
  );
}

/** The configured server without a trailing slash, refused if it is unsafe. */
export function secureBaseUrl(runtime: Runtime) {
  const url = parseUrl(runtime.baseUrl);
  if (!url || url.username || url.password || url.search || url.hash)
    throw new CliError(
      "The OpenMemory URL is not valid. Use a plain address such as https://openmemory.example.com.",
    );
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isLoopback(url.hostname))
  )
    throw new CliError(
      `Refusing to send credentials to ${url.origin}: use https (plain http is only allowed for this machine).`,
    );
  return trimSlashes(url.href);
}

export function trimSlashes(url: string) {
  return url.replace(/\/+$/, "");
}

/** Parses a server-provided URL, or returns undefined if it is on another origin. */
export function sameOriginUrl(baseUrl: string, value: unknown) {
  const url = parseUrl(value);
  return url &&
    url.origin === new URL(baseUrl).origin &&
    !url.username &&
    !url.password
    ? url
    : undefined;
}

function retryAfterMs(runtime: Runtime, header: string | null) {
  if (!header) return undefined;
  const seconds = Number(header);
  const wait = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(header) - runtime.now();
  return Number.isFinite(wait) ? Math.max(0, wait) : undefined;
}

/**
 * Sends one request without following redirects. Throws TransientError when it
 * is worth repeating, and returns every other reply. `secrets` are removed from
 * the printable error fields in case the server echoes them.
 */
async function send(
  runtime: Runtime,
  url: string,
  init: RequestInit,
  secrets: string[] = [],
): Promise<Reply> {
  const { origin, pathname } = new URL(url);
  let response: Response;
  let text: string;
  try {
    response = await runtime.fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    throw new TransientError(
      `Could not reach ${origin} (${clean(String(code ?? name ?? "network error"))}).`,
    );
  }
  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  )
    throw new CliError(
      `${origin}${pathname} answered with a redirect, which is refused for sign-in requests. Check the OpenMemory URL.`,
    );

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object")
      body = parsed as Record<string, unknown>;
  } catch {
    // Proxies answer with HTML. The status says enough.
  }
  const printable = (value: unknown) => {
    if (typeof value !== "string") return undefined;
    let result = value;
    for (const secret of secrets)
      if (secret) result = result.replaceAll(secret, "[redacted]");
    return clean(result) || undefined;
  };
  const error = printable(body.error);
  const { status } = response;
  if (
    (status === 408 || status === 429 || status >= 500) &&
    error !== "slow_down"
  ) {
    const wait = retryAfterMs(runtime, response.headers.get("retry-after"));
    throw new TransientError(
      `${origin} is unavailable right now (HTTP ${status}).${wait ? ` It asked to wait ${Math.ceil(wait / 1000)}s.` : ""}`,
      wait,
    );
  }
  return {
    ok: response.ok,
    status,
    body,
    error,
    description: printable(body.error_description ?? body.message),
  };
}

export function getJson(runtime: Runtime, url: string) {
  return send(runtime, url, { headers: { accept: "application/json" } });
}

export function postJson(runtime: Runtime, url: string, body: unknown) {
  return send(runtime, url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

const SECRET_FIELDS = [
  "device_code",
  "refresh_token",
  "token",
  "code",
  "code_verifier",
];

export function postForm(
  runtime: Runtime,
  url: string,
  form: Record<string, string>,
) {
  return send(
    runtime,
    url,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
    },
    SECRET_FIELDS.map((field) => form[field] ?? ""),
  );
}

export function replyError(action: string, reply: Reply) {
  const reason = [reply.error, reply.description].filter(Boolean).join(": ");
  return new CliError(
    `${action} failed (HTTP ${reply.status})${reason ? `: ${reason}` : ""}`,
  );
}

/** Repeats a request that failed for a passing reason, three attempts in all. */
export async function retryTransient<T>(
  runtime: Runtime,
  attempt: () => Promise<T>,
): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof TransientError) || tries >= 3) throw error;
      const wait = Math.max(1000 * 2 ** (tries - 1), error.retryAfterMs ?? 0);
      if (wait > MAX_RETRY_WAIT_MS) throw error;
      await runtime.sleep(wait);
    }
  }
}
