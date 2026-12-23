import { normalizeTenantId } from "@openmemory/core";
import { resolveOpenMemorySession } from "./better-auth";
import type { Env } from "./env";
import {
  loggableErrorMessage,
  ServiceUnavailableError,
} from "./service-errors";
import { isLocalHostname } from "./utils";

const USER_HEADER = "x-openmemory-user-id";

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
      message: `Pass ${USER_HEADER} for local development. API key auth will replace this header in production.`,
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
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = bytesA.length ^ bytesB.length;
  for (let index = 0; index < bytesA.length; index += 1) {
    diff |= (bytesA[index] ?? 0) ^ (bytesB[index] ?? 0);
  }
  return diff === 0;
}

export async function resolveAuth(env: Env, headers: HeaderSource) {
  if (!env.OPENMEMORY_API_TOKEN) {
    return { ok: true as const };
  }

  const provided = getHeader(headers, "authorization");
  const expected = `Bearer ${env.OPENMEMORY_API_TOKEN}`;
  if (provided && (await constantTimeEqual(provided, expected))) {
    return { ok: true as const };
  }

  return {
    ok: false as const,
    error: "unauthorized" as const,
    message: "Pass a valid bearer token.",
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
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}
