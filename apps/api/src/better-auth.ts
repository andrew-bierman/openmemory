import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { type MemoryDB, memoryAdapter } from "@better-auth/memory-adapter";
import {
  oauthProvider,
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { type BetterAuthOptions, betterAuth } from "better-auth/minimal";
import { jwt } from "better-auth/plugins";
import { github, google } from "better-auth/social-providers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { type CimdTransport, openMemoryCimd } from "./cimd";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  deviceCode,
  jwks,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
} from "./db/schema";
import {
  deviceAuthorizationPlugin,
  deviceRequestGuard,
} from "./device-authorization";
import type { Env } from "./env";
import {
  bindAuthorizationCode,
  createGrantClaimsResolver,
} from "./oauth-grant";
import {
  isAllowedAuthEmail,
  isAllowedAuthUser,
  passwordlessGuard,
  passwordlessPlugin,
  passwordlessReady,
  signUpAllowed,
} from "./passwordless";
import { isLocalHostname, resolveResourceBaseUrl } from "./utils";

const AUTH_BASE_PATH = "/api/auth";
export const DASHBOARD_CLIENT_SOURCE = "openmemory-dashboard";
const DEFAULT_LOCAL_AUTH_URL = "http://127.0.0.1:8787";
const OFFERED_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "memory:read",
  "memory:write",
  "memory:shared:read",
];
const OFFERED_SCOPE_SET: ReadonlySet<string> = new Set(OFFERED_SCOPES);
const MCP_PROTECTED_RESOURCE_SCOPES = [
  "openid",
  "profile",
  // MCP SDK clients request exactly these, and get no refresh token
  // without it.
  "offline_access",
  "memory:read",
  "memory:write",
  "memory:shared:read",
];
const WHITESPACE_PATTERN = /\s+/;
const SESSION_COOKIE_NAME = "better-auth.session_token";
const SECURE_SESSION_COOKIE_NAME = "__Secure-better-auth.session_token";
const memoryDb: MemoryDB = {};

export type OpenMemoryAuthOptions = {
  // Replaces the network under Client ID Metadata Documents. Tests only.
  cimdFetch?: CimdTransport;
};
let localDevSecret: string | undefined;

export class AuthConfigurationError extends Error {
  readonly status = 503;
  readonly code = "auth_not_configured";

  constructor(message = "BETTER_AUTH_SECRET is not configured.") {
    super(message);
  }
}

function isLocalUrl(value: string) {
  try {
    return isLocalHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

function resolveAuthSecret(env: Env, request: Request, baseURL: string) {
  const configured = env.BETTER_AUTH_SECRET?.trim();
  if (configured) {
    return configured;
  }
  if (isLocalUrl(request.url) && isLocalUrl(baseURL)) {
    if (!localDevSecret) {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      localDevSecret = Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    }
    return localDevSecret;
  }
  throw new AuthConfigurationError();
}

function beforeAuthRequest(env: Env) {
  const guard = passwordlessGuard(env);
  const deviceGuard = deviceRequestGuard(env, OFFERED_SCOPES);
  return createAuthMiddleware(async (ctx) => {
    await guard(ctx);
    await deviceGuard(ctx);
    // RFC 7591 section 2 lets the server narrow a registration to what it
    // offers. Clients often ask for scopes from other servers, and rejecting
    // them with invalid_scope blocks the connection. With nothing left, register
    // as if no scope was sent, which is every scope offered. 1.7 stores every
    // dynamic client with all offered scopes whatever it asked for, so this only
    // keeps unknown ones from failing the registration.
    if (
      ctx.path === "/oauth2/register" &&
      typeof ctx.body?.scope === "string"
    ) {
      const requested: string[] = ctx.body.scope
        .split(WHITESPACE_PATTERN)
        .filter(Boolean);
      const offered = requested.filter((value) => OFFERED_SCOPE_SET.has(value));
      if (offered.length === requested.length) return;
      return {
        context: {
          body: {
            ...ctx.body,
            scope: (offered.length ? offered : OFFERED_SCOPES).join(" "),
          },
        },
      };
    }
    // MCP SDK clients request every advertised scope, whatever they registered,
    // and one unregistered scope fails the whole authorization. Narrow to the
    // registration for dashboard clients, which choose a subset. Others only
    // lose offline_access, which they may predate.
    if (ctx.path !== "/oauth2/authorize") return;
    const requested: string[] = ctx.query?.scope?.split(" ") ?? [];
    if (!requested.length) return;
    const client = await ctx.context.adapter.findOne<{
      scopes?: string[];
      metadata?: unknown;
    }>({
      model: "oauthClient",
      where: [{ field: "clientId", value: ctx.query?.client_id }],
    });
    const registered = client?.scopes;
    if (!registered) return;
    const dashboard = JSON.stringify(client.metadata ?? "").includes(
      DASHBOARD_CLIENT_SOURCE,
    );
    const granted = requested.filter(
      (value) =>
        registered.includes(value) ||
        (!dashboard && value !== "offline_access"),
    );
    if (!granted.length || granted.length === requested.length) return;
    return {
      context: { query: { ...ctx.query, scope: granted.join(" ") } },
    };
  });
}

// A refresh token can carry more than its client registered, from before the
// registration was enforced. invalid_grant makes SDK clients drop it and
// authorize again; they do not recover from invalid_scope.
const retireOverbroadGrant = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/oauth2/token" || ctx.body?.scope) return;
  if (ctx.body?.grant_type !== "refresh_token") return;
  // The provider throws better-call's APIError, not Better Auth's subclass.
  const returned = ctx.context.returned as { body?: { error?: string } };
  if (returned?.body?.error === "invalid_scope")
    throw new APIError("BAD_REQUEST", {
      error: "invalid_grant",
      error_description: "OAuth grant exceeds the client registration",
    });
});

export function createOpenMemoryAuth(
  env: Env,
  request: Request,
  options: OpenMemoryAuthOptions = {},
) {
  const baseURL = resolveAuthBaseUrl(env, request);
  const secret = resolveAuthSecret(env, request, baseURL);
  const trustedOrigins = resolveTrustedOrigins(env, baseURL);
  const socialProviders = createSocialProviders(env);
  const resolveGrantClaims = createGrantClaimsResolver(env, request);

  const auth = betterAuth({
    appName: "OpenMemory",
    basePath: AUTH_BASE_PATH,
    baseURL,
    secret,
    database: createAuthDatabase(env, resolveGrantClaims.captureDeviceCode),
    trustedOrigins,
    hooks: { before: beforeAuthRequest(env), after: retireOverbroadGrant },
    session: { cookieCache: { enabled: false } },
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        requireLocalEmailVerified: true,
        allowDifferentEmails: false,
        trustedProviders: [],
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async () => (signUpAllowed(env) ? undefined : false),
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (
              !env.BETTER_AUTH_SECRET ||
              (!signUpAllowed(env) &&
                !(await isAllowedAuthUser(env, session.userId)))
            )
              throw new APIError("FORBIDDEN", {
                message: "Sign-in is unavailable.",
              });
            return { data: session };
          },
        },
      },
      verification: {
        create: {
          before: async (verification) => ({
            data: {
              ...verification,
              value: await bindAuthorizationCode(env, verification.value),
            },
          }),
        },
      },
    },
    emailAndPassword: {
      enabled: false,
    },
    socialProviders,
    // Instead of Better Auth's stock /error page. A sign-in that fails after
    // its state is read returns to that flow's errorCallbackURL.
    onAPIError: { errorURL: `${baseURL}/login` },
    advanced: {
      defaultCookieAttributes: {
        sameSite: "lax",
        secure: baseURL.startsWith("https://"),
      },
    },
    plugins: [
      passwordlessPlugin(env),
      jwt(),
      oauthProvider({
        scopes: OFFERED_SCOPES,
        resources: [baseURL, `${baseURL}/mcp`],
        // Every client may request either resource, as validAudiences allowed.
        // Clients registered before 1.7 have no oauth_client_resource rows.
        enforcePerClientResources: false,
        resourceSeedScope: "process",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // 1.7 reads an omitted application_type as "web", which refuses the
        // http://127.0.0.1 callbacks MCP SDK clients register. "infer" treats
        // loopback and custom-scheme callbacks as native, web stays strict.
        clientRegistrationDefaultApplicationType: "infer",
        loginPage: "/login",
        consentPage: "/consent",
        prefix: {
          opaqueAccessToken: "om_at_",
          refreshToken: "om_rt_",
          clientSecret: "om_cs_",
        },
        customAccessTokenClaims: async ({ user }) => {
          if (
            !user?.id ||
            (!signUpAllowed(env) && !(await isAllowedAuthUser(env, user.id)))
          )
            throw new APIError("FORBIDDEN", {
              message: "Sign-in is unavailable.",
            });
          return new URL(request.url).pathname.endsWith("/oauth2/token")
            ? resolveGrantClaims.claims(user.id)
            : { tenantId: user.id };
        },
        customTokenResponseFields: async ({
          user,
          grantType,
          verificationValue,
        }) => {
          if (
            !user?.id ||
            (!signUpAllowed(env) && !(await isAllowedAuthUser(env, user.id)))
          )
            throw new APIError("FORBIDDEN", {
              message: "Sign-in is unavailable.",
            });
          return resolveGrantClaims.prepare(
            user.id,
            grantType,
            verificationValue,
          );
        },
        generateRefreshToken: () => resolveGrantClaims.generateRefreshToken(),
        customIdTokenClaims: ({ user }) => ({
          "https://openmemory.dev/tenant_id": user.id,
        }),
      }),
      openMemoryCimd(env, request, options.cimdFetch),
      deviceAuthorizationPlugin(baseURL),
    ],
  } satisfies BetterAuthOptions);
  // Better Auth exposes setPassword only through auth.api, without a
  // route path. A path-based before hook therefore cannot block this method.
  return {
    ...auth,
    api: {
      ...auth.api,
      setPassword: Object.assign(
        async (..._args: Parameters<typeof auth.api.setPassword>) => {
          throw new APIError("FORBIDDEN", {
            message: "This authentication method is disabled.",
          });
        },
        auth.api.setPassword,
      ),
    },
  };
}

export function handleOpenMemoryAuthRequest(
  env: Env,
  request: Request,
  options?: OpenMemoryAuthOptions,
) {
  const pathname = new URL(request.url).pathname;
  if (pathname === `${AUTH_BASE_PATH}/capabilities`) {
    const socialProviders: string[] = [];
    if (env.AUTH_DB && env.BETTER_AUTH_SECRET) {
      if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
        socialProviders.push("github");
      }
      if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
        socialProviders.push("google");
      }
    }
    return json({
      emailOTP: passwordlessReady(env),
      socialProviders,
    });
  }

  // `/api/auth/get-session` and `/.well-known/oauth-protected-resource/mcp`
  // do not use the Better Auth router; enforce secret configuration without
  // constructing the full Better Auth instance, Drizzle adapter, and 5 plugins.
  if (
    pathname === `${AUTH_BASE_PATH}/get-session` ||
    pathname === "/.well-known/oauth-protected-resource/mcp"
  ) {
    const authBaseUrl = resolveAuthBaseUrl(env, request);
    try {
      resolveAuthSecret(env, request, authBaseUrl);
    } catch (error) {
      if (error instanceof AuthConfigurationError) {
        return json(
          {
            error: error.code,
            message: "Authentication is not configured.",
          },
          error.status,
        );
      }
      throw error;
    }

    if (pathname === `${AUTH_BASE_PATH}/get-session`) {
      return handleOpenMemorySessionRequest(env, request);
    }

    const resourceBaseUrl = resolveResourceBaseUrl(authBaseUrl);
    return json(
      {
        resource: `${resourceBaseUrl}/mcp`,
        // RFC 9728: issuer identifiers, not metadata document URLs.
        authorization_servers: [`${authBaseUrl}${AUTH_BASE_PATH}`],
        scopes_supported: MCP_PROTECTED_RESOURCE_SCOPES,
        bearer_methods_supported: ["header"],
      },
      200,
      {
        "cache-control": "public, max-age=300",
      },
    );
  }

  let auth: ReturnType<typeof createOpenMemoryAuth>;
  try {
    auth = createOpenMemoryAuth(env, request, options);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return json(
        {
          error: error.code,
          message: "Authentication is not configured.",
        },
        error.status,
      );
    }
    throw error;
  }

  if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return oauthProviderAuthServerMetadata(auth)(request);
  }

  if (pathname.startsWith("/.well-known/openid-configuration")) {
    return oauthProviderOpenIdConfigMetadata(auth)(request);
  }

  return auth.handler(request);
}

export async function resolveOpenMemorySession(env: Env, request: Request) {
  const token = getSessionToken(request.headers);
  if (!token || !env.AUTH_DB) {
    return undefined;
  }

  const db = drizzle(env.AUTH_DB);
  const rows = await db
    .select({
      session: authSession,
      user: authUser,
    })
    .from(authSession)
    .innerJoin(authUser, eq(authSession.userId, authUser.id))
    .where(eq(authSession.token, token))
    .limit(1);
  const row = rows[0];

  if (!row || toTime(row.session.expiresAt) <= Date.now()) {
    return undefined;
  }

  if (
    !row.user.emailVerified ||
    (!signUpAllowed(env) && !isAllowedAuthEmail(env, row.user.email))
  )
    return undefined;
  return row;
}

export function resolveAuthBaseUrl(env: Env, request: Request) {
  if (env.BETTER_AUTH_URL) {
    return trimTrailingSlash(env.BETTER_AUTH_URL);
  }

  const url = new URL(request.url);
  return trimTrailingSlash(url.origin || DEFAULT_LOCAL_AUTH_URL);
}

export function resolveTrustedOrigins(env: Env, baseURL: string) {
  const origins = new Set<string>([baseURL]);
  try {
    const parsedBase = new URL(baseURL);
    if (isLocalHostname(parsedBase.hostname)) {
      origins.add("http://127.0.0.1:54152");
      origins.add("http://localhost:54152");
      origins.add("http://*.localhost");
      origins.add("http://*.localhost:*");
      origins.add("https://*.localhost");
      origins.add("https://*.localhost:*");
    }
  } catch {
    // Ignore invalid baseURL strings.
  }
  for (const candidate of [
    env.OPENMEMORY_BASE_URL,
    ...(env.OPENMEMORY_CORS_ALLOWED_ORIGINS ?? "").split(","),
  ]) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed origin entries.
    }
  }
  return [...origins];
}

export function isAuthRoute(pathname: string) {
  return (
    pathname.startsWith(AUTH_BASE_PATH) ||
    pathname.startsWith("/.well-known/oauth-authorization-server") ||
    pathname.startsWith("/.well-known/oauth-protected-resource") ||
    pathname.startsWith("/.well-known/openid-configuration")
  );
}

function json(body: unknown, status = 200, headers?: Record<string, string>) {
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(headers ?? {})) {
    responseHeaders.set(key, value);
  }
  responseHeaders.set("content-type", "application/json");

  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

function createAuthDatabase(
  env: Env,
  onDeviceCodeConsumed: (row: unknown) => void,
): BetterAuthOptions["database"] {
  if (!env.AUTH_DB) {
    return memoryAdapter(memoryDb);
  }

  const createAdapter = drizzleAdapter(drizzle(env.AUTH_DB), {
    provider: "sqlite",
    schema: {
      user: authUser,
      session: authSession,
      account: authAccount,
      verification: authVerification,
      jwks,
      oauthClient,
      oauthResource,
      oauthClientResource,
      oauthClientAssertion,
      oauthAccessToken,
      oauthRefreshToken,
      oauthConsent,
      deviceCode,
    },
    transaction: false,
  });
  return (options: BetterAuthOptions) => {
    const adapter = createAdapter(options);
    return {
      ...adapter,
      // Redeeming a device code deletes its row and passes none of it to the
      // token hooks. Taking the grant from the deleted row itself, not from an
      // earlier read, leaves no gap for an approval to land in.
      consumeOne: async <T>(
        data: Parameters<typeof adapter.consumeOne<T>>[0],
      ) => {
        const row = await adapter.consumeOne<T>(data);
        if (data.model === "deviceCode") onDeviceCodeConsumed(row);
        return row;
      },
    };
  };
}

function createSocialProviders(env: Env) {
  if (!env.AUTH_DB || !env.BETTER_AUTH_SECRET) return {};
  const allowSignUp = signUpAllowed(env);
  const {
    GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
  } = env;
  return {
    ...(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET
      ? {
          github: {
            disableSignUp: !allowSignUp,
            clientId: GITHUB_CLIENT_ID,
            clientSecret: GITHUB_CLIENT_SECRET,
            getUserInfo: async (
              token: Parameters<ReturnType<typeof github>["getUserInfo"]>[0],
            ) => {
              const info = await github({
                clientId: GITHUB_CLIENT_ID,
                clientSecret: GITHUB_CLIENT_SECRET,
              }).getUserInfo(token);
              return info?.user.emailVerified &&
                info.user.email &&
                (allowSignUp || isAllowedAuthEmail(env, info.user.email))
                ? info
                : null;
            },
          },
        }
      : {}),
    ...(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET
      ? {
          google: {
            disableSignUp: !allowSignUp,
            clientId: GOOGLE_CLIENT_ID,
            clientSecret: GOOGLE_CLIENT_SECRET,
            getUserInfo: async (
              token: Parameters<ReturnType<typeof google>["getUserInfo"]>[0],
            ) => {
              const info = await google({
                clientId: GOOGLE_CLIENT_ID,
                clientSecret: GOOGLE_CLIENT_SECRET,
              }).getUserInfo(token);
              return info?.user.emailVerified &&
                info.user.email &&
                (allowSignUp || isAllowedAuthEmail(env, info.user.email))
                ? info
                : null;
            },
          },
        }
      : {}),
  };
}

function trimTrailingSlash(value: string) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* "/" */) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

async function handleOpenMemorySessionRequest(env: Env, request: Request) {
  const session = await resolveOpenMemorySession(env, request);
  return new Response(JSON.stringify(session ?? null), {
    headers: { "content-type": "application/json" },
  });
}

export function getSessionToken(headers: Headers) {
  const cookie = headers.get("cookie");
  if (!cookie || !cookie.includes(SESSION_COOKIE_NAME)) {
    return undefined;
  }

  let fallbackToken: string | undefined;
  let start = 0;
  while (start <= cookie.length) {
    const semi = cookie.indexOf(";", start);
    const end = semi === -1 ? cookie.length : semi;
    const part = cookie.slice(start, end).trim();
    if (part.length > 0) {
      const eqIdx = part.indexOf("=");
      if (eqIdx > 0) {
        const rawName = part.slice(0, eqIdx);
        if (
          rawName === SESSION_COOKIE_NAME ||
          rawName === SECURE_SESSION_COOKIE_NAME
        ) {
          const encodedValue = part.slice(eqIdx + 1);
          try {
            const value = encodedValue.includes("%")
              ? decodeURIComponent(encodedValue)
              : encodedValue;
            const dotIdx = value.indexOf(".");
            const token = dotIdx === -1 ? value : value.slice(0, dotIdx);
            if (token) {
              if (rawName === SECURE_SESSION_COOKIE_NAME) {
                return token;
              }
              fallbackToken ??= token;
            }
          } catch {
            // Ignore malformed percent-encoded cookie values.
          }
        }
      }
    }
    if (semi === -1) break;
    start = semi + 1;
  }

  return fallbackToken;
}

function toTime(value: Date | number | string) {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === "number") {
    return value < 10_000_000_000 ? value * 1000 : value;
  }

  return new Date(value).getTime();
}
