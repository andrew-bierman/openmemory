import { and, count, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import {
  DASHBOARD_CLIENT_SOURCE,
  resolveOpenMemorySession,
} from "./better-auth";
import {
  authUser,
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "./db/schema";
import type { Env } from "./env";
import { readOAuthClientRequest } from "./oauth-client-request";
import {
  getPlanLimits,
  PlanQuotaError,
  planErrorPayload,
  resolveTenantPlan,
} from "./plans";

const DEFAULT_MCP_SCOPES = ["openid", "profile", "memory:read", "memory:write"];
const ALLOWED_MCP_SCOPES = [
  ...DEFAULT_MCP_SCOPES,
  "memory:shared:read",
  "offline_access",
];
const ALLOWED_MCP_SCOPE_SET: ReadonlySet<string> = new Set(ALLOWED_MCP_SCOPES);
const WHITESPACE_PATTERN = /\s+/;
const MAX_REDIRECT_URIS = 10;
const MAX_CLIENT_NAME_LENGTH = 120;
const CLIENT_ID_PREFIX = "om_mcp";

const OAuthClientInputSchema = z.object({
  name: z.string().optional(),
  redirectUris: z.array(z.string()).optional(),
  scopes: z.array(z.string()).optional(),
});

export async function listOAuthClients(env: Env, request: Request) {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return { status: 401, body: { error: "unauthorized" as const } };
  }
  if (!env.AUTH_DB) {
    return { status: 200, body: [] };
  }

  const db = drizzle(env.AUTH_DB);
  const rows = await db
    .select({
      clientId: oauthClient.clientId,
      name: oauthClient.name,
      redirectUris: oauthClient.redirectUris,
      tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
      grantTypes: oauthClient.grantTypes,
      responseTypes: oauthClient.responseTypes,
      scopes: oauthClient.scopes,
      public: oauthClient.public,
      disabled: oauthClient.disabled,
      requirePKCE: oauthClient.requirePKCE,
      createdAt: oauthClient.createdAt,
      updatedAt: oauthClient.updatedAt,
    })
    .from(oauthClient)
    .where(eq(oauthClient.userId, session.user.id));

  return {
    status: 200,
    body: rows.map(serializeOAuthClient),
  };
}

export async function createOAuthClient(env: Env, request: Request) {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return { status: 401, body: { error: "unauthorized" as const } };
  }
  if (!env.AUTH_DB) {
    return {
      status: 503,
      body: { error: "auth_database_unavailable" as const },
    };
  }

  const result = await readOAuthClientRequest(request);
  if ("status" in result) return result;

  const parsed = parseOAuthClientInput(result.input);
  if ("error" in parsed) {
    return { status: 400, body: parsed };
  }

  const now = new Date();
  const nowEpoch = Math.floor(now.getTime() / 1000);
  const plan = await resolveTenantPlan(env, {
    userId: session.user.id,
    email: session.user.email,
  });
  const limits = getPlanLimits(plan);
  const clientId = `${CLIENT_ID_PREFIX}_${crypto.randomUUID()}`;
  const redirectUrisJson = JSON.stringify(parsed.redirectUris);
  const grantTypesJson = JSON.stringify([
    "authorization_code",
    "refresh_token",
  ]);
  const responseTypesJson = JSON.stringify(["code"]);
  // Every dashboard client has the refresh_token grant.
  const scopesText = JSON.stringify([
    ...new Set([...parsed.scopes, "offline_access"]),
  ]);
  const metadataJson = JSON.stringify({
    source: DASHBOARD_CLIENT_SOURCE,
    kind: "mcp",
  });
  const db = drizzle(env.AUTH_DB);
  // One statement keeps the quota check and the insert atomic.
  const [inserted] = await db
    .insert(oauthClient)
    .select((qb) =>
      qb
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as("id"),
          clientId: sql<string>`${clientId}`.as("client_id"),
          clientSecret: sql<string | null>`NULL`.as("client_secret"),
          name: sql<string>`${parsed.name}`.as("name"),
          redirectUris: sql<string>`${redirectUrisJson}`.as("redirect_uris"),
          tokenEndpointAuthMethod: sql<string>`'none'`.as(
            "token_endpoint_auth_method",
          ),
          grantTypes: sql<string>`${grantTypesJson}`.as("grant_types"),
          responseTypes: sql<string>`${responseTypesJson}`.as("response_types"),
          scopes: sql<string>`${scopesText}`.as("scopes"),
          public: sql<boolean>`1`.as("public"),
          disabled: sql<boolean>`0`.as("disabled"),
          skipConsent: sql<boolean>`0`.as("skip_consent"),
          requirePKCE: sql<boolean>`1`.as("require_pkce"),
          referenceId: sql<string | null>`NULL`.as("reference_id"),
          metadata: sql<string>`${metadataJson}`.as("metadata"),
          userId: authUser.id,
          createdAt: sql<Date>`${nowEpoch}`.as("created_at"),
          updatedAt: sql<Date>`${nowEpoch}`.as("updated_at"),
          // Insert-select must list every column in table order. These are the
          // Better Auth 1.7 columns, left at their defaults.
          clientDiscoveryId: sql<string | null>`NULL`.as("client_discovery_id"),
          enableEndSession: sql<boolean | null>`NULL`.as("enable_end_session"),
          subjectType: sql<string | null>`NULL`.as("subject_type"),
          clientCredentialsScopes: sql<string>`'[]'`.as(
            "client_credentials_scopes",
          ),
          uri: sql<string | null>`NULL`.as("uri"),
          icon: sql<string | null>`NULL`.as("icon"),
          contacts: sql<string | null>`NULL`.as("contacts"),
          tos: sql<string | null>`NULL`.as("tos"),
          policy: sql<string | null>`NULL`.as("policy"),
          softwareId: sql<string | null>`NULL`.as("software_id"),
          softwareVersion: sql<string | null>`NULL`.as("software_version"),
          softwareStatement: sql<string | null>`NULL`.as("software_statement"),
          postLogoutRedirectUris: sql<string | null>`NULL`.as(
            "post_logout_redirect_uris",
          ),
          backchannelLogoutUri: sql<string | null>`NULL`.as(
            "backchannel_logout_uri",
          ),
          backchannelLogoutSessionRequired: sql<boolean | null>`NULL`.as(
            "backchannel_logout_session_required",
          ),
          applicationType: sql<string | null>`NULL`.as("application_type"),
          jwks: sql<string | null>`NULL`.as("jwks"),
          jwksUri: sql<string | null>`NULL`.as("jwks_uri"),
          dpopBoundAccessTokens: sql<boolean>`0`.as("dpop_bound_access_tokens"),
        })
        .from(authUser)
        .where(
          and(
            eq(authUser.id, session.user.id),
            gt(
              sql`${limits.maxOAuthClients}`,
              qb
                .select({ active: count() })
                .from(oauthClient)
                .where(
                  and(
                    eq(oauthClient.userId, session.user.id),
                    eq(sql`coalesce(${oauthClient.disabled}, 0)`, 0),
                  ),
                ),
            ),
          ),
        ),
    )
    .returning({ clientId: oauthClient.clientId });

  if (!inserted) {
    const quotaError = new PlanQuotaError({
      status: 429,
      code: "oauth_client_limit_exceeded",
      message: `OAuth client limit (${limits.maxOAuthClients}) reached for ${plan} plan.`,
      plan,
      limit: limits.maxOAuthClients,
      used: limits.maxOAuthClients,
    });
    return { status: 429 as const, body: planErrorPayload(env, quotaError) };
  }

  return {
    status: 201,
    body: serializeOAuthClient({
      clientId: inserted.clientId,
      name: parsed.name,
      redirectUris: redirectUrisJson,
      tokenEndpointAuthMethod: "none",
      grantTypes: grantTypesJson,
      responseTypes: responseTypesJson,
      scopes: scopesText,
      public: true,
      disabled: false,
      requirePKCE: true,
      createdAt: now,
      updatedAt: now,
    }),
  };
}

export async function disableOAuthClient(
  env: Env,
  request: Request,
  clientId: string,
) {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return { status: 401, body: { error: "unauthorized" as const } };
  }
  if (!env.AUTH_DB) {
    return { status: 404, body: { error: "not_found" as const } };
  }

  const db = drizzle(env.AUTH_DB);
  const now = new Date();
  const result = await db
    .update(oauthClient)
    .set({ disabled: true, updatedAt: now })
    .where(
      and(
        eq(oauthClient.clientId, clientId),
        eq(oauthClient.userId, session.user.id),
      ),
    )
    .returning({ clientId: oauthClient.clientId });

  if (result.length === 0) {
    return { status: 404, body: { error: "not_found" as const } };
  }

  await Promise.all([
    revokeOAuthTokens(db, clientId, session.user.id),
    db
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.clientId, clientId),
          eq(oauthConsent.userId, session.user.id),
        ),
      ),
  ]);

  return {
    status: 200,
    body: {
      clientId,
      disabled: true,
      revoked: true,
    },
  };
}

export async function listOAuthConnections(env: Env, request: Request) {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return { status: 401, body: { error: "unauthorized" as const } };
  }
  if (!env.AUTH_DB) {
    return { status: 200, body: [] };
  }

  const db = drizzle(env.AUTH_DB);
  const rows = await db
    .select({
      clientId: oauthConsent.clientId,
      scopes: oauthConsent.scopes,
      consentCreatedAt: oauthConsent.createdAt,
      consentUpdatedAt: oauthConsent.updatedAt,
      clientName: oauthClient.name,
      redirectUris: oauthClient.redirectUris,
      disabled: oauthClient.disabled,
    })
    .from(oauthConsent)
    .leftJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
    .where(eq(oauthConsent.userId, session.user.id));

  return {
    status: 200,
    body: rows.map((row) => ({
      clientId: row.clientId,
      name: row.clientName ?? row.clientId,
      scopes: splitScope(row.scopes),
      redirectUris: parseJsonStringArray(row.redirectUris),
      disabled: Boolean(row.disabled),
      createdAt: toIso(row.consentCreatedAt),
      updatedAt: toIso(row.consentUpdatedAt),
    })),
  };
}

export async function revokeOAuthConnection(
  env: Env,
  request: Request,
  clientId: string,
) {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return { status: 401, body: { error: "unauthorized" as const } };
  }
  if (!env.AUTH_DB) {
    return { status: 404, body: { error: "not_found" as const } };
  }

  const db = drizzle(env.AUTH_DB);
  const [, result] = await Promise.all([
    revokeOAuthTokens(db, clientId, session.user.id),
    db
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.clientId, clientId),
          eq(oauthConsent.userId, session.user.id),
        ),
      )
      .returning({ clientId: oauthConsent.clientId }),
  ]);

  if (result.length === 0) {
    return { status: 404, body: { error: "not_found" as const } };
  }

  return {
    status: 200,
    body: {
      clientId,
      revoked: true,
    },
  };
}

async function revokeOAuthTokens(
  db: ReturnType<typeof drizzle>,
  clientId: string,
  userId: string,
) {
  await Promise.all([
    db
      .delete(deviceCode)
      .where(
        and(
          eq(deviceCode.oauthClientId, clientId),
          eq(deviceCode.userId, userId),
        ),
      ),
    db
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.clientId, clientId),
          eq(oauthAccessToken.userId, userId),
        ),
      ),
    db
      .delete(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.clientId, clientId),
          eq(oauthRefreshToken.userId, userId),
        ),
      ),
  ]);
}

function parseOAuthClientInput(value: unknown) {
  const result = OAuthClientInputSchema.safeParse(value);
  if (!result.success) {
    return {
      error: "invalid_client_input" as const,
      message:
        "Provide an object with an optional string name and arrays of strings for redirectUris and scopes.",
    };
  }
  const input = result.data;
  const name = (input.name ?? "OpenMemory MCP Client").trim();
  if (!name || name.length > MAX_CLIENT_NAME_LENGTH) {
    return {
      error: "invalid_client_name" as const,
      message: `Client name must be between 1 and ${MAX_CLIENT_NAME_LENGTH} characters.`,
    };
  }

  const redirectUris = Array.from(
    new Set(
      (input.redirectUris ?? []).map((uri) => uri.trim()).filter(Boolean),
    ),
  );
  if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    return {
      error: "invalid_redirect_uris" as const,
      message: `Provide between 1 and ${MAX_REDIRECT_URIS} redirect URIs.`,
    };
  }
  if (!redirectUris.every(isAllowedRedirectUri)) {
    return {
      error: "invalid_redirect_uri" as const,
      message:
        "Redirect URIs must use http://localhost, http://127.0.0.1, or https://.",
    };
  }

  const requestedScopes = input.scopes?.length
    ? input.scopes
    : DEFAULT_MCP_SCOPES;
  const scopes = Array.from(
    new Set(requestedScopes.map((scope) => scope.trim()).filter(Boolean)),
  );
  if (!scopes.every((scope) => ALLOWED_MCP_SCOPE_SET.has(scope))) {
    return {
      error: "invalid_scope" as const,
      message: `Scopes must be limited to: ${ALLOWED_MCP_SCOPES.join(" ")}.`,
    };
  }

  return { name, redirectUris, scopes };
}

function isAllowedRedirectUri(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") {
      return true;
    }
    if (url.protocol !== "http:") {
      return false;
    }
    return url.hostname === "localhost" || url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

function serializeOAuthClient(row: {
  clientId: string;
  name: string | null;
  redirectUris: string | null;
  tokenEndpointAuthMethod: string | null;
  grantTypes: string | null;
  responseTypes: string | null;
  scopes: string | null;
  public: boolean | null;
  disabled: boolean | null;
  requirePKCE: boolean | null;
  createdAt: Date | number | string | null;
  updatedAt: Date | number | string | null;
}) {
  return {
    clientId: row.clientId,
    name: row.name ?? row.clientId,
    redirectUris: parseJsonStringArray(row.redirectUris),
    tokenEndpointAuthMethod: row.tokenEndpointAuthMethod ?? "none",
    grantTypes: parseJsonStringArray(row.grantTypes),
    responseTypes: parseJsonStringArray(row.responseTypes),
    scopes: splitScope(row.scopes),
    public: Boolean(row.public),
    disabled: Boolean(row.disabled),
    requirePKCE: Boolean(row.requirePKCE),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function splitScope(value: string | null) {
  if (!value) {
    return [];
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return [];
  }

  if (trimmed.charCodeAt(0) === 91 /* "[" */) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      // Fall back to OAuth's standard space-delimited scope string format.
    }
  }

  return trimmed.split(WHITESPACE_PATTERN).filter(Boolean);
}

function parseJsonStringArray(value: string | null) {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function toIso(value: Date | number | string | null) {
  if (value === null) {
    return undefined;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return new Date(
      value < 10_000_000_000 ? value * 1000 : value,
    ).toISOString();
  }
  return new Date(value).toISOString();
}
