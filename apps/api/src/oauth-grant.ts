import { DEVICE_CODE_GRANT_TYPE } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { oauthConsent } from "./db/schema";
import type { Env } from "./env";

type GrantClaims = { tenantId: string; grantId: string; grantVersion: string };

type ParsedTokenRequest = {
  clientId: string | undefined;
  grantType: unknown;
  refreshToken: unknown;
};

const TEXT_DECODER = new TextDecoder();
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;
const HEX_BYTE_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

function isTokenEndpointRequest(request: Request): boolean {
  if (!request.url.includes("/oauth2/token")) return false;
  return new URL(request.url).pathname.endsWith("/oauth2/token");
}

// Capture one generation before the provider concurrently creates access and
// refresh tokens. Both artifacts retain this binding across revocation races.
export function createGrantClaimsResolver(env: Env, request: Request) {
  // Only `/oauth2/token` requests ever invoke `load()`; avoid cloning request
  // bodies on every other `/api/auth/*` call, and clone at most once here.
  const tokenSnapshot = isTokenEndpointRequest(request)
    ? request.clone()
    : undefined;
  let captured: Promise<GrantClaims> | undefined;
  let capturedUser: string | undefined;
  let redeemedDeviceCode: Partial<GrantClaims> | undefined;
  async function load(userId: string | undefined): Promise<GrantClaims> {
    if (!env.AUTH_DB || !userId || !tokenSnapshot) throw invalidGrant();
    const parsed = await readTokenRequest(tokenSnapshot);
    if (!parsed.clientId) throw invalidGrant();
    let priorRefresh: Pick<GrantClaims, "grantId" | "grantVersion"> | undefined;
    if (parsed.grantType === "refresh_token") {
      priorRefresh = readRefreshBinding(parsed.refreshToken);
      if (!priorRefresh) throw invalidGrant();
    }
    const [grant] = await drizzle(env.AUTH_DB)
      .select({
        id: oauthConsent.id,
        grantVersion: oauthConsent.grantVersion,
      })
      .from(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, userId),
          eq(oauthConsent.clientId, parsed.clientId),
        ),
      )
      .limit(1);
    if (!grant?.grantVersion) throw invalidGrant();
    if (
      priorRefresh &&
      (priorRefresh.grantId !== grant.id ||
        priorRefresh.grantVersion !== grant.grantVersion)
    ) {
      throw invalidGrant();
    }
    return {
      tenantId: userId,
      grantId: grant.id,
      grantVersion: grant.grantVersion,
    };
  }
  function claims(userId: string | undefined) {
    if (captured && userId !== capturedUser) throw invalidGrant();
    capturedUser = userId;
    captured ??= load(userId);
    return captured;
  }
  return {
    claims,
    /** Takes the device code row that this request just redeemed. */
    captureDeviceCode(row: unknown) {
      redeemedDeviceCode = (row as Partial<GrantClaims> | null) ?? undefined;
    },
    async prepare(
      userId: string | undefined,
      grantType: string,
      verificationValue?: unknown,
    ) {
      const current = await claims(userId);
      if (
        grantType === "authorization_code" ||
        grantType === DEVICE_CODE_GRANT_TYPE
      ) {
        const prior =
          grantType === DEVICE_CODE_GRANT_TYPE
            ? redeemedDeviceCode
            : (
                verificationValue as
                  { openMemoryGrant?: Partial<GrantClaims> } | undefined
              )?.openMemoryGrant;
        if (
          !prior ||
          prior.grantId !== current.grantId ||
          prior.grantVersion !== current.grantVersion
        )
          throw invalidGrant();
      }
      return {};
    },
    async generateRefreshToken() {
      if (!captured) throw invalidGrant();
      return createBoundRefreshToken(await captured);
    },
  };
}

export async function bindAuthorizationCode(env: Env, value: string) {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (parsed?.type !== "authorization_code") return value;
  const clientId = (parsed.query as { client_id?: unknown } | undefined)
    ?.client_id;
  if (
    !env.AUTH_DB ||
    typeof parsed.userId !== "string" ||
    typeof clientId !== "string"
  )
    throw invalidGrant();
  const [grant] = await drizzle(env.AUTH_DB)
    .select({
      id: oauthConsent.id,
      grantVersion: oauthConsent.grantVersion,
    })
    .from(oauthConsent)
    .where(
      and(
        eq(oauthConsent.userId, parsed.userId),
        eq(oauthConsent.clientId, clientId),
      ),
    )
    .limit(1);
  if (!grant?.grantVersion) throw invalidGrant();
  return JSON.stringify({
    ...parsed,
    openMemoryGrant: { grantId: grant.id, grantVersion: grant.grantVersion },
  });
}

export function createBoundRefreshToken(
  grant: Pick<GrantClaims, "grantId" | "grantVersion">,
) {
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  let nonce = "";
  for (const byte of randomBytes) {
    nonce += HEX_BYTE_TABLE[byte] ?? "00";
  }
  const binding = btoa(
    JSON.stringify({
      grantId: grant.grantId,
      grantVersion: grant.grantVersion,
    }),
  );
  return `g1.${nonce}.${binding}`;
}

function readRefreshBinding(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  const raw = value.startsWith("om_rt_") ? value.slice(6) : value;
  const parts = raw.split(".");
  if (
    parts.length !== 3 ||
    parts[0] !== "g1" ||
    !HEX_64_PATTERN.test(parts[1] ?? "")
  )
    return undefined;
  try {
    const binding = JSON.parse(atob(parts[2] ?? ""));
    return binding &&
      typeof binding.grantId === "string" &&
      typeof binding.grantVersion === "string"
      ? (binding as Pick<GrantClaims, "grantId" | "grantVersion">)
      : undefined;
  } catch {
    return undefined;
  }
}

function invalidGrant() {
  return new APIError("BAD_REQUEST", {
    error: "invalid_grant",
    error_description: "OAuth grant is unavailable or has changed",
  });
}

function resolveClientId(
  authorization: string | null,
  bodyClient: unknown,
): string | undefined {
  if (bodyClient != null && typeof bodyClient !== "string") return undefined;
  if (authorization?.startsWith("Basic ")) {
    try {
      const binary = atob(authorization.slice(6));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      const decoded = TEXT_DECODER.decode(bytes);
      const colon = decoded.indexOf(":");
      if (colon < 1 || colon === decoded.length - 1) return undefined;
      const basicClient = decoded.slice(0, colon);
      // The provider prefers Basic. Reject conflicting identities rather than
      // binding a token to a grant selected from a different body identity.
      if (bodyClient && bodyClient !== basicClient) return undefined;
      return basicClient;
    } catch {
      return undefined;
    }
  }
  return typeof bodyClient === "string" && bodyClient ? bodyClient : undefined;
}

async function readTokenRequest(request: Request): Promise<ParsedTokenRequest> {
  if (!isTokenEndpointRequest(request)) {
    return {
      clientId: undefined,
      grantType: undefined,
      refreshToken: undefined,
    };
  }
  let bodyClient: unknown;
  let grantType: unknown;
  let refreshToken: unknown;
  if (request.headers.get("content-type")?.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    bodyClient = body.client_id;
    grantType = body.grant_type;
    refreshToken = body.refresh_token;
  } else {
    const params = new URLSearchParams(await request.text());
    let seenClient = false;
    for (const [key, value] of params) {
      if (key === "client_id") {
        if (seenClient) {
          return {
            clientId: undefined,
            grantType: undefined,
            refreshToken: undefined,
          };
        }
        seenClient = true;
        bodyClient = value;
      } else if (key === "grant_type") {
        grantType = value;
      } else if (key === "refresh_token") {
        refreshToken = value;
      }
    }
  }
  return {
    clientId: resolveClientId(request.headers.get("authorization"), bodyClient),
    grantType,
    refreshToken,
  };
}

export async function readTokenClientId(request: Request) {
  return (await readTokenRequest(request)).clientId;
}
