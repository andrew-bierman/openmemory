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
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  jwks,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "./db/schema";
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
const DEFAULT_LOCAL_AUTH_URL = "http://127.0.0.1:8787";
const memoryDb: MemoryDB = {};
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
  return createAuthMiddleware(async (ctx) => {
    await guard(ctx);
    // Clients registered before the protected resource advertised
    // offline_access still request every advertised scope. Drop the one they
    // never registered; otherwise the whole authorization is invalid_scope.
    if (ctx.path !== "/oauth2/authorize") return;
    const requested: string[] = ctx.query?.scope?.split(" ") ?? [];
    if (!requested.includes("offline_access")) return;
    const client = await ctx.context.adapter.findOne<{ scopes?: string[] }>({
      model: "oauthClient",
      where: [{ field: "clientId", value: ctx.query?.client_id }],
    });
    if (!client?.scopes || client.scopes.includes("offline_access")) return;
    const scope = requested
      .filter((value) => value !== "offline_access")
      .join(" ");
    return { context: { query: { ...ctx.query, scope } } };
  });
}

export function createOpenMemoryAuth(env: Env, request: Request) {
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
    database: createAuthDatabase(env),
    trustedOrigins,
    hooks: { before: beforeAuthRequest(env) },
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
        scopes: [
          "openid",
          "profile",
          "email",
          "offline_access",
          "memory:read",
          "memory:write",
          "memory:shared:read",
        ],
        validAudiences: [baseURL, `${baseURL}/mcp`],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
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
        silenceWarnings: {
          oauthAuthServerConfig: true,
          openidConfig: true,
        },
      }),
    ],
  } satisfies BetterAuthOptions);
  // Better Auth 1.6.14 exposes setPassword only through auth.api, without a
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

export function handleOpenMemoryAuthRequest(env: Env, request: Request) {
  const pathname = new URL(request.url).pathname;
  if (pathname === `${AUTH_BASE_PATH}/capabilities`) {
    return json({
      emailOTP: passwordlessReady(env),
      socialProviders: Object.keys(createSocialProviders(env)),
    });
  }

  let auth: ReturnType<typeof createOpenMemoryAuth>;
  try {
    auth = createOpenMemoryAuth(env, request);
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

  if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return oauthProviderAuthServerMetadata(auth)(request);
  }

  if (pathname.startsWith("/.well-known/openid-configuration")) {
    return oauthProviderOpenIdConfigMetadata(auth)(request);
  }

  if (pathname === "/.well-known/oauth-protected-resource/mcp") {
    const authBaseUrl = resolveAuthBaseUrl(env, request);
    const resourceBaseUrl = resolveResourceBaseUrl(authBaseUrl);
    return json(
      {
        resource: `${resourceBaseUrl}/mcp`,
        // RFC 9728: issuer identifiers, not metadata document URLs.
        authorization_servers: [`${authBaseUrl}${AUTH_BASE_PATH}`],
        scopes_supported: [
          "openid",
          "profile",
          // MCP SDK clients request exactly these, and get no refresh token
          // without it.
          "offline_access",
          "memory:read",
          "memory:write",
          "memory:shared:read",
        ],
        bearer_methods_supported: ["header"],
      },
      200,
      {
        "cache-control": "public, max-age=300",
      },
    );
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

function createAuthDatabase(env: Env): BetterAuthOptions["database"] {
  if (!env.AUTH_DB) {
    return memoryAdapter(memoryDb);
  }

  return drizzleAdapter(drizzle(env.AUTH_DB), {
    provider: "sqlite",
    schema: {
      user: authUser,
      session: authSession,
      account: authAccount,
      verification: authVerification,
      jwks,
      oauthClient,
      oauthAccessToken,
      oauthRefreshToken,
      oauthConsent,
    },
    transaction: false,
  });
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
  return value.replace(/\/+$/, "");
}

async function handleOpenMemorySessionRequest(env: Env, request: Request) {
  const session = await resolveOpenMemorySession(env, request);
  return new Response(JSON.stringify(session ?? null), {
    headers: { "content-type": "application/json" },
  });
}

export function getSessionToken(headers: Headers) {
  const cookie = headers.get("cookie");
  if (!cookie) {
    return undefined;
  }

  let fallbackToken: string | undefined;
  for (const part of cookie.split(";")) {
    const [rawName, ...rawValue] = part.trim().split("=");
    if (
      rawName === "better-auth.session_token" ||
      rawName === "__Secure-better-auth.session_token"
    ) {
      try {
        const value = decodeURIComponent(rawValue.join("="));
        const token = value.split(".")[0];
        if (!token) continue;
        if (rawName === "__Secure-better-auth.session_token") {
          return token;
        }
        fallbackToken ??= token;
      } catch {
        continue;
      }
    }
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
