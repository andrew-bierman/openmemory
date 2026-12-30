import { normalizeTenantId } from "@openmemory/core";
import { resolveOpenMemorySession } from "./better-auth";
import type { Env } from "./env";
import {
  resolveOAuthResource,
  verifyOAuthAccessToken,
} from "./oauth-access-token";
import {
  loggableErrorMessage,
  ServiceUnavailableError,
} from "./service-errors";
import { isLocalHostname } from "./utils";

const USER_HEADER = "x-openmemory-user-id";
const TEXT_ENCODER = new TextEncoder();
const BEARER_TOKEN_PATTERN = /^Bearer +(.*)$/i;

export type HeaderSource = Headers | Record<string, string | undefined>;

export function resolveTenant(
  headers: HeaderSource,
  options: { allowHeaderTenant?: boolean } = {},
) {
  if (options.allowHeaderTenant === false) {
    return {
      error: "header_tenant_disabled" as const,
      message:
        "Header tenant mode is available only for local development. Use OAuth-backed identity outside localhost.",
    };
  }

  const rawTenant =
    getHeader(headers, USER_HEADER) ?? getHeader(headers, "x-user-id");

  if (!rawTenant) {
    return {
      error: "missing_tenant" as const,
      message: `Pass ${USER_HEADER} for local development, or send an OAuth access token as a bearer.`,
    };
  }

  const tenantId = normalizeTenantId(rawTenant);
  if (!tenantId) {
    return { error: "invalid_tenant" as const };
  }

  return { tenantId };
}

export async function constantTimeEqual(
  a: string,
  b: string,
): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(a)),
    crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = bytesA.length ^ bytesB.length;
  for (let index = 0; index < bytesA.length; index += 1) {
    diff |= (bytesA[index] ?? 0) ^ (bytesB[index] ?? 0);
  }
  return diff === 0;
}

/** The token of a bearer header. The scheme may be written in any letter case. */
export function readBearerToken(authorization: string | null | undefined) {
  return authorization?.match(BEARER_TOKEN_PATTERN)?.[1]?.trim();
}

/** `WWW-Authenticate` for a token that is valid but lacks a scope. A new grant
 * replaces the old one, so `scopes` must include those already held. */
export function insufficientScopeChallenge(
  resourceBaseURL: string,
  scopes: Iterable<string>,
) {
  return `Bearer error="insufficient_scope", scope="${[...new Set(scopes)].join(" ")}", resource_metadata="${resourceBaseURL}/.well-known/oauth-protected-resource/mcp"`;
}

export async function resolveAuth(env: Env, headers: HeaderSource) {
  if (!env.OPENMEMORY_API_TOKEN) {
    return { ok: true as const };
  }

  const provided = readBearerToken(getHeader(headers, "authorization"));
  if (
    provided &&
    (await constantTimeEqual(provided, env.OPENMEMORY_API_TOKEN))
  ) {
    return { ok: true as const };
  }

  return {
    ok: false as const,
    error: "unauthorized" as const,
    message: "Pass a valid bearer token.",
  };
}

export type BearerTenant = {
  tenantId: string;
  /** The token's raw subject: the account id used for D1 and plan lookups. */
  userId: string;
  scopes: Set<string>;
};

export type BearerTenantResult =
  | { ok: true; bearerTenant: BearerTenant }
  | {
      ok: false;
      error: "unauthorized";
      message: string;
      /** `WWW-Authenticate` value for the 401. */
      challenge: string;
    };

const JWT_SHAPE = /^[^.\s]+\.[^.\s]+\.[^.\s]+$/;

/**
 * Identity from an OAuth access token on a REST request. `undefined` when the
 * request carries no such token (no bearer, the `OPENMEMORY_API_TOKEN` gate
 * value, or anything not shaped like a JWT), which leaves the cookie and
 * local header paths as they were. A JWT-shaped bearer is the identity: when
 * it does not verify the request is refused, never retried as another caller.
 */
export async function resolveBearerTenant(
  env: Env,
  request: Request,
  headers: HeaderSource,
): Promise<BearerTenantResult | undefined> {
  const accessToken = readBearerToken(getHeader(headers, "authorization"));
  if (!accessToken || !JWT_SHAPE.test(accessToken)) return undefined;
  if (
    env.OPENMEMORY_API_TOKEN &&
    (await constantTimeEqual(accessToken, env.OPENMEMORY_API_TOKEN))
  ) {
    return undefined;
  }

  const { issuer, resourceBaseURL } = resolveOAuthResource(env, request);
  const verified = await verifyOAuthAccessToken(env, accessToken, {
    issuer,
    // The provider issues tokens for either resource, so a token an MCP
    // client already holds works here too.
    audience: [resourceBaseURL, `${resourceBaseURL}/mcp`],
  });
  if (!verified.ok && verified.reason === "unavailable") {
    throw new ServiceUnavailableError("auth_unavailable");
  }
  const sub = verified.ok ? verified.payload.sub : undefined;
  const tenantId = typeof sub === "string" ? normalizeTenantId(sub) : undefined;
  if (!verified.ok || typeof sub !== "string" || !tenantId) {
    return {
      ok: false,
      error: "unauthorized",
      message:
        !verified.ok && verified.reason === "inactive_grant"
          ? "The OAuth grant behind this access token is no longer active."
          : "The OAuth access token is invalid or expired.",
      challenge: `Bearer error="invalid_token", resource_metadata="${resourceBaseURL}/.well-known/oauth-protected-resource/mcp"`,
    };
  }

  return {
    ok: true,
    bearerTenant: {
      tenantId,
      userId: sub,
      scopes: verified.scopes,
    },
  };
}

export const getGraph = (env: Env, tenantId: string) => {
  const id = env.MEMORY_GRAPHS.idFromName(tenantId);
  return env.MEMORY_GRAPHS.get(id);
};

export async function resolveSessionTenant(env: Env, request: Request) {
  try {
    const session = await resolveOpenMemorySession(env, request);
    const rawTenant = session?.user?.id;
    const tenantId =
      typeof rawTenant === "string" ? normalizeTenantId(rawTenant) : undefined;

    return tenantId && session
      ? {
          tenantId,
          userId: session.user.id,
          email: session.user.email,
        }
      : undefined;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.session_resolve_error",
        message: loggableErrorMessage(error),
      }),
    );
    // Not `undefined`: that would tell a signed-in user to sign in again.
    throw new ServiceUnavailableError("auth_unavailable", { cause: error });
  }
}

export function isLocalDevelopmentRequest(request: Request) {
  const hostname = new URL(request.url).hostname;
  return isLocalHostname(hostname);
}

function getHeader(headers: HeaderSource, name: string) {
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }

  if (name in headers) {
    return headers[name];
  }
  const target = name.toLowerCase();
  if (target in headers) {
    return headers[target];
  }
  for (const key in headers) {
    if (
      Object.prototype.hasOwnProperty.call(headers, key) &&
      key.toLowerCase() === target
    ) {
      return headers[key];
    }
  }
  return undefined;
}
