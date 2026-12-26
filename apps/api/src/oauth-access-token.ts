import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import type { JSONWebKeySet, JWTPayload } from "jose";
import { resolveAuthBaseUrl } from "./better-auth";
import { authUser, jwks, oauthClient, oauthConsent } from "./db/schema";
import type { Env } from "./env";
import { isAllowedAuthUser } from "./passwordless";
import { loggableErrorMessage } from "./service-errors";
import { resolveResourceBaseUrl } from "./utils";

export type OAuthAccessTokenResult =
  | { ok: true; payload: JWTPayload; scopes: Set<string> }
  | { ok: false; reason: "invalid" | "inactive_grant" | "unavailable" };

/**
 * Verifies an OAuth access token's signature, issuer and audience, then that
 * the grant behind it is still current. Shared by `/mcp` and the REST API.
 * `unavailable` means the keys or the grant could not be read, which says
 * nothing about the token.
 */
export async function verifyOAuthAccessToken(
  env: Env,
  accessToken: string,
  options: { issuer: string; audience: string | string[] },
): Promise<OAuthAccessTokenResult> {
  // A failed key or grant lookup says nothing about the token. Answering 401
  // would make clients drop a valid connection and start OAuth again.
  let dependencyFailed = false;
  const lookup = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      dependencyFailed = true;
      throw error;
    }
  };

  try {
    const payload = await verifyJwsAccessToken(accessToken, {
      jwksFetch: () => lookup(() => readJwks(env, options.issuer)),
      verifyOptions: {
        issuer: options.issuer,
        audience: options.audience,
      },
    });
    // JWT access tokens are stateless in Better Auth. Signature validation alone
    // cannot observe a disconnected client or deleted account.
    if (!(await lookup(() => hasCurrentOAuthGrant(env, payload)))) {
      return { ok: false, reason: "inactive_grant" };
    }
    return {
      ok: true,
      payload,
      scopes: new Set(String(payload.scope ?? "").split(" ")),
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.mcp_token_verify_error",
        message: loggableErrorMessage(error),
      }),
    );
    return {
      ok: false,
      reason: dependencyFailed ? "unavailable" : "invalid",
    };
  }
}

/** The token issuer and the resource base URL its audiences are built on. */
export function resolveOAuthResource(env: Env, request: Request) {
  const authBaseURL = resolveAuthBaseUrl(env, request);
  return {
    issuer: authBaseURL.endsWith("/api/auth")
      ? authBaseURL
      : `${authBaseURL}/api/auth`,
    resourceBaseURL: resolveResourceBaseUrl(authBaseURL),
  };
}

async function hasCurrentOAuthGrant(env: Env, payload: JWTPayload) {
  if (
    !env.AUTH_DB ||
    typeof payload.sub !== "string" ||
    typeof payload.azp !== "string" ||
    typeof payload.grantId !== "string" ||
    typeof payload.grantVersion !== "string" ||
    !payload.grantVersion ||
    typeof payload.iat !== "number" ||
    !Number.isFinite(payload.iat) ||
    (payload.tenantId !== undefined && payload.tenantId !== payload.sub)
  ) {
    return false;
  }

  if (!(await isAllowedAuthUser(env, payload.sub))) return false;

  // Check the consenting user, not the client owner: public OAuth clients can
  // legitimately be used by multiple users. Do not cache this revocation check.
  const [grant] = await drizzle(env.AUTH_DB)
    .select({
      id: oauthConsent.id,
      grantVersion: oauthConsent.grantVersion,
      disabled: oauthClient.disabled,
      scopes: oauthConsent.scopes,
      createdAt: oauthConsent.createdAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(authUser, eq(authUser.id, oauthConsent.userId))
    .where(
      and(
        eq(oauthConsent.userId, payload.sub),
        eq(oauthConsent.clientId, payload.azp),
      ),
    )
    .limit(1);
  if (
    !grant ||
    grant.disabled ||
    grant.id !== payload.grantId ||
    grant.grantVersion !== payload.grantVersion ||
    grant.createdAt.getTime() / 1000 > payload.iat
  ) {
    return false;
  }

  let grantedScopes: unknown;
  try {
    grantedScopes = JSON.parse(grant.scopes);
  } catch {
    grantedScopes = grant.scopes.split(/\s+/);
  }
  if (!Array.isArray(grantedScopes)) return false;
  const scopes = new Set(grantedScopes);
  return String(payload.scope ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .every((scope) => scopes.has(scope));
}

async function readJwks(env: Env, issuer: string): Promise<JSONWebKeySet> {
  if (!env.AUTH_DB) {
    const response = await fetch(`${issuer}/jwks`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`JWKS fetch failed with ${response.status}`);
    }
    return (await response.json()) as JSONWebKeySet;
  }

  const results = await drizzle(env.AUTH_DB)
    .select({ id: jwks.id, publicKey: jwks.publicKey })
    .from(jwks);

  // One unreadable row must not take every token down with it: skip it, and
  // let a token signed by that key fail as an ordinary invalid token.
  const keys: JSONWebKeySet["keys"] = [];
  for (const row of results) {
    try {
      const publicKey: unknown = JSON.parse(row.publicKey);
      if (typeof publicKey !== "object" || publicKey === null) {
        throw new Error("jwk_not_an_object");
      }
      keys.push({ ...publicKey, alg: "EdDSA", kid: row.id });
    } catch {
      console.error(
        JSON.stringify({
          event: "openmemory.jwks_row_unreadable",
          kid: row.id,
        }),
      );
    }
  }
  return { keys };
}
