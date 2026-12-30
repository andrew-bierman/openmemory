import {
  DEVICE_CODE_GRANT_TYPE,
  oauthDeviceAuthorization,
} from "@better-auth/oauth-provider";
import {
  APIError,
  createAuthMiddleware,
  getAuthoritativeSessionFromCtx,
} from "better-auth/api";
import { and, eq, gt, lt, notExists, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { deviceCode, oauthClient, oauthConsent } from "./db/schema";
import type { Env } from "./env";
import { isAllowedAuthUser } from "./passwordless";

export { DEVICE_CODE_GRANT_TYPE };

const DEVICE_CODE_LIFETIME_MS = 10 * 60_000;
const WHITESPACE_PATTERN = /\s+/;
const NON_ALNUM_PATTERN = /[^a-zA-Z0-9]/g;

/**
 * RFC 8628 for registered OAuth clients. Better Auth owns the codes, polling
 * and single use; `deviceRequestGuard` ties an approval to an OpenMemory grant.
 */
export function deviceAuthorizationPlugin(baseURL: string) {
  const plugin = oauthDeviceAuthorization({
    expiresIn: "10m",
    interval: "5s",
    verificationUri: `${baseURL}/device`,
  });
  // POST /device/token turns a code into a full session token. Only
  // /oauth2/token may redeem one, for a scoped and revocable grant.
  const { deviceToken: _deviceToken, ...endpoints } = plugin.endpoints;
  const { deviceCode: model } = plugin.schema;
  return {
    ...plugin,
    endpoints,
    // The stock rule allows five lookups until ten quiet minutes pass, which a
    // few typos or reloads use up, and does not cover approve or deny.
    // checkOAuthRegistrationRateLimit bounds all three instead.
    rateLimit: [],
    schema: {
      ...plugin.schema,
      deviceCode: {
        ...model,
        fields: {
          ...model.fields,
          grantId: { type: "string" as const, required: false },
          grantVersion: { type: "string" as const, required: false },
        },
      },
    },
  };
}

/** Runs before Better Auth's own device endpoints, which repeat their checks. */
export function deviceRequestGuard(env: Env, offeredScopes: string[]) {
  const offeredScopeSet = new Set(offeredScopes);
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path === "/device/code") {
      checkDeviceRequest(ctx.body, offeredScopeSet);
      await deleteExpiredDeviceCodes(env);
    } else if (ctx.path === "/device/approve") {
      const session = await getAuthoritativeSessionFromCtx(ctx);
      // Better Auth answers a missing session itself.
      if (!session) return;
      // An unverified account counts as signed out everywhere else too, and a
      // token issued to one would never be accepted.
      if (!(await isAllowedAuthUser(env, session.user.id)))
        throw new APIError("UNAUTHORIZED", {
          error: "unauthorized",
          error_description: "Sign in again to approve this device",
        });
      await grantDeviceRequest(env, session.user.id, ctx.body?.userCode);
    }
  });
}

function checkDeviceRequest(
  body: unknown,
  offeredScopeSet: ReadonlySet<string>,
) {
  const input = (body ?? {}) as Record<string, unknown>;
  // Better Auth would assign the code to this user before they ever saw it.
  // Any mention is refused: it reads a repeated form field differently.
  if ("user_id" in input)
    throw new APIError("BAD_REQUEST", {
      error: "invalid_request",
      error_description: "user_id is not supported",
    });
  const scopes = splitScopes(input.scope);
  if (!scopes.length)
    throw new APIError("BAD_REQUEST", {
      error: "invalid_scope",
      error_description: "scope is required",
    });
  const unknown = scopes.find((scope) => !offeredScopeSet.has(scope));
  if (unknown)
    throw new APIError("BAD_REQUEST", {
      error: "invalid_scope",
      error_description: `scope ${unknown} is not offered`,
    });
}

async function deleteExpiredDeviceCodes(env: Env) {
  if (!env.AUTH_DB) return;
  // Kept for one more lifetime, so a client still polling is told
  // expired_token rather than that its code never existed.
  await drizzle(env.AUTH_DB)
    .delete(deviceCode)
    .where(
      lt(deviceCode.expiresAt, new Date(Date.now() - DEVICE_CODE_LIFETIME_MS)),
    );
}

/**
 * Records the user's consent and binds it to the code while the code is still
 * pending, so no poll can find an approved code without its grant. Returns
 * without writing when Better Auth is about to refuse the approval; if the code
 * changes in between, it stays unbound and redemption refuses it.
 */
async function grantDeviceRequest(env: Env, userId: string, userCode: unknown) {
  if (!env.AUTH_DB || typeof userCode !== "string") return;
  const orm = drizzle(env.AUTH_DB);
  const [request] = await orm
    .select({
      id: deviceCode.id,
      scope: deviceCode.scope,
      clientId: oauthClient.clientId,
      disabled: oauthClient.disabled,
    })
    .from(deviceCode)
    .innerJoin(oauthClient, eq(oauthClient.clientId, deviceCode.oauthClientId))
    .where(
      and(
        eq(
          deviceCode.userCode,
          userCode.replace(NON_ALNUM_PATTERN, "").toUpperCase(),
        ),
        eq(deviceCode.userId, userId),
        eq(deviceCode.status, "pending"),
        gt(deviceCode.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!request) return;
  const requested = splitScopes(request.scope);
  if (request.disabled || !requested.length)
    throw new APIError("BAD_REQUEST", {
      error: "invalid_client",
      error_description: "This client can no longer be approved",
    });

  const consentOfUser = and(
    eq(oauthConsent.userId, userId),
    eq(oauthConsent.clientId, request.clientId),
  );
  const pendingRequest = and(
    eq(deviceCode.id, request.id),
    eq(deviceCode.userId, userId),
    eq(deviceCode.status, "pending"),
  );
  const [consent] = await orm
    .select({ id: oauthConsent.id, scopes: oauthConsent.scopes })
    .from(oauthConsent)
    .where(consentOfUser)
    .limit(1);
  // Triggers assign grant_version, so it is read inside the same transaction,
  // after the write that may have changed it.
  const bind = orm
    .update(deviceCode)
    .set({
      grantId: sql`(${orm
        .select({ id: oauthConsent.id })
        .from(oauthConsent)
        .where(consentOfUser)
        .limit(1)})`,
      grantVersion: sql`(${orm
        .select({ grantVersion: oauthConsent.grantVersion })
        .from(oauthConsent)
        .where(consentOfUser)
        .limit(1)})`,
    })
    .where(pendingRequest);
  const granted = readStoredScopes(consent?.scopes);
  const grantedSet = new Set(granted);
  if (!consent) {
    const now = Math.floor(Date.now() / 1000);
    await orm.batch([
      // Nothing makes (user, client) unique, so two codes approved at once must
      // not each add a consent. Columns are listed in table order.
      orm.insert(oauthConsent).select((qb) =>
        qb
          .select({
            grantVersion: sql<string>`''`.as("grant_version"),
            id: sql<string>`${crypto.randomUUID()}`.as("id"),
            clientId: sql<string>`${request.clientId}`.as("client_id"),
            userId: sql<string>`${userId}`.as("user_id"),
            referenceId: sql<string | null>`NULL`.as("reference_id"),
            scopes: sql<string>`${JSON.stringify(requested)}`.as("scopes"),
            createdAt: sql<Date>`${now}`.as("created_at"),
            updatedAt: sql<Date>`${now}`.as("updated_at"),
            resources: deviceCode.resources,
            requestedUserInfoClaims: sql<string | null>`NULL`.as(
              "requested_user_info_claims",
            ),
          })
          .from(deviceCode)
          .where(
            and(
              pendingRequest,
              notExists(
                orm
                  .select({ id: oauthConsent.id })
                  .from(oauthConsent)
                  .where(consentOfUser),
              ),
            ),
          ),
      ),
      bind,
    ]);
  } else if (!requested.every((scope) => grantedSet.has(scope))) {
    for (const scope of requested) {
      grantedSet.add(scope);
    }
    await orm.batch([
      orm
        .update(oauthConsent)
        .set({
          scopes: JSON.stringify([...grantedSet]),
          updatedAt: new Date(),
        })
        // Skipped if the consent changed since it was read.
        .where(
          and(
            eq(oauthConsent.id, consent.id),
            eq(oauthConsent.scopes, consent.scopes),
          ),
        ),
      bind,
    ]);
  } else {
    await bind;
  }

  const [bound] = await orm
    .select({ scopes: oauthConsent.scopes })
    .from(deviceCode)
    .innerJoin(
      oauthConsent,
      and(
        eq(oauthConsent.id, deviceCode.grantId),
        eq(oauthConsent.grantVersion, deviceCode.grantVersion),
      ),
    )
    .where(pendingRequest)
    .limit(1);
  const coveredSet = new Set(readStoredScopes(bound?.scopes));
  if (!requested.every((scope) => coveredSet.has(scope)))
    throw new APIError("CONFLICT", {
      error: "temporarily_unavailable",
      error_description:
        "This connection changed while it was being approved. Try again.",
    });
}

function splitScopes(value: unknown) {
  return typeof value === "string"
    ? [...new Set(value.split(WHITESPACE_PATTERN).filter(Boolean))]
    : [];
}

function readStoredScopes(value: string | undefined) {
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.charCodeAt(0) === 91 /* "[" */) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed))
        return parsed.filter((scope) => typeof scope === "string");
    } catch {
      // Consents from before 1.7 may hold a space-separated list.
    }
  }
  return splitScopes(trimmed);
}
