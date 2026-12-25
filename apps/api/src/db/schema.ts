import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const authUser = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const authSession = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "cascade" }),
});

export const authAccount = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", {
    mode: "timestamp",
  }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", {
    mode: "timestamp",
  }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const authVerification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
});

export const jwks = sqliteTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp" }),
  alg: text("alg"),
  crv: text("crv"),
});

// Better Auth reads string lists as JSON. Dashboard clients created before
// 0.5.5 stored "a b c", which it could not parse and so did not restrict at all.
// Read those as the JSON it expects, keeping the refresh tokens they could get.
const clientScopes = customType<{ data: string; driverData: string }>({
  dataType: () => "text",
  fromDriver: (value) =>
    value.startsWith("[")
      ? value
      : JSON.stringify([
          ...new Set([...value.split(" ").filter(Boolean), "offline_access"]),
        ]),
});

export const oauthClient = sqliteTable("oauth_client", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull().unique(),
  clientSecret: text("client_secret"),
  name: text("name"),
  redirectUris: text("redirect_uris").notNull(),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
  grantTypes: text("grant_types"),
  responseTypes: text("response_types"),
  scopes: clientScopes("scopes"),
  public: integer("public", { mode: "boolean" }),
  disabled: integer("disabled", { mode: "boolean" }).default(false),
  skipConsent: integer("skip_consent", { mode: "boolean" }),
  requirePKCE: integer("require_pkce", { mode: "boolean" }),
  referenceId: text("reference_id"),
  metadata: text("metadata"),
  userId: text("user_id").references(() => authUser.id, {
    onDelete: "cascade",
  }),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
  // Columns below are read by Better Auth 1.7. Every one is nullable or has a
  // default so inserts from 1.6.x, which do not know them, keep working. The
  // legacy `public` column above is kept until a later contract migration.
  clientDiscoveryId: text("client_discovery_id"),
  enableEndSession: integer("enable_end_session", { mode: "boolean" }),
  subjectType: text("subject_type"),
  clientCredentialsScopes: text("client_credentials_scopes").default("[]"),
  uri: text("uri"),
  icon: text("icon"),
  contacts: text("contacts"),
  tos: text("tos"),
  policy: text("policy"),
  softwareId: text("software_id"),
  softwareVersion: text("software_version"),
  softwareStatement: text("software_statement"),
  postLogoutRedirectUris: text("post_logout_redirect_uris"),
  backchannelLogoutUri: text("backchannel_logout_uri"),
  backchannelLogoutSessionRequired: integer(
    "backchannel_logout_session_required",
    { mode: "boolean" },
  ),
  applicationType: text("application_type"),
  jwks: text("jwks"),
  jwksUri: text("jwks_uri"),
  dpopBoundAccessTokens: integer("dpop_bound_access_tokens", {
    mode: "boolean",
  }).default(false),
});

export const oauthResource = sqliteTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes"),
  customClaims: text("custom_claims"),
  dpopBoundAccessTokensRequired: integer("dpop_bound_access_tokens_required", {
    mode: "boolean",
  }).default(false),
  disabled: integer("disabled", { mode: "boolean" }).default(false),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
  policyVersion: integer("policy_version").default(1),
  metadata: text("metadata"),
});

export const oauthClientResource = sqliteTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" }),
  },
  (table) => [
    index("oauth_client_resource_client_id_idx").on(table.clientId),
    index("oauth_client_resource_resource_id_idx").on(table.resourceId),
  ],
);

// Single-use record of private_key_jwt client assertion `jti` digests.
export const oauthClientAssertion = sqliteTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
});

export const oauthAccessToken = sqliteTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: text("session_id"),
    userId: text("user_id"),
    referenceId: text("reference_id"),
    refreshId: text("refresh_id"),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    scopes: text("scopes").notNull(),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    revoked: integer("revoked", { mode: "timestamp" }),
    confirmation: text("confirmation"),
  },
  (table) => [
    index("oauth_access_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
  ],
);

export const oauthRefreshToken = sqliteTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: text("session_id"),
    userId: text("user_id").notNull(),
    referenceId: text("reference_id"),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    revoked: integer("revoked", { mode: "timestamp" }),
    authTime: integer("auth_time", { mode: "timestamp" }),
    scopes: text("scopes").notNull(),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    rotatedAt: integer("rotated_at", { mode: "timestamp" }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: integer("rotation_replay_expires_at", {
      mode: "timestamp",
    }),
    confirmation: text("confirmation"),
  },
  (table) => [
    index("oauth_refresh_token_authorization_code_id_idx").on(
      table.authorizationCodeId,
    ),
  ],
);

export const oauthConsent = sqliteTable(
  "oauth_consent",
  {
    grantVersion: text("grant_version").notNull().default(""),
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(),
    userId: text("user_id").notNull(),
    referenceId: text("reference_id"),
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
  },
  (table) => [
    index("oauth_consent_user_client_idx").on(table.userId, table.clientId),
  ],
);

// RFC 8628 device authorization requests. `grantId` and `grantVersion` are ours:
// approval records the consent it was given under, and redemption refuses the
// code if that consent has since been revoked or changed.
export const deviceCode = sqliteTable(
  "device_code",
  {
    id: text("id").primaryKey(),
    deviceCode: text("device_code").notNull().unique(),
    userCode: text("user_code").notNull().unique(),
    userId: text("user_id").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    status: text("status").notNull(),
    lastPolledAt: integer("last_polled_at", { mode: "timestamp" }),
    pollingInterval: integer("polling_interval"),
    clientId: text("client_id"),
    scope: text("scope"),
    resources: text("resources"),
    oauthClientId: text("oauth_client_id"),
    grantId: text("grant_id"),
    grantVersion: text("grant_version"),
  },
  (table) => [
    index("device_code_expires_at_idx").on(table.expiresAt),
    index("device_code_user_id_idx").on(table.userId),
  ],
);

export const workspace = sqliteTable(
  "workspace",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    plan: text("plan").notNull().default("free"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  () => [check("workspace_plan_check", sql`plan IN ('free', 'pro')`)],
);

export const workspaceMember = sqliteTable(
  "workspace_member",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => authUser.id, {
      onDelete: "set null",
    }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (table) => ({
    workspaceUser: uniqueIndex("workspace_member_user_idx")
      .on(table.workspaceId, table.userId)
      .where(sql`${table.acceptedAt} IS NOT NULL`),
    workspaceEmail: uniqueIndex("workspace_member_workspace_email_idx").on(
      table.workspaceId,
      table.email,
    ),
  }),
);

export const workspaceInvitation = sqliteTable(
  "workspace_invitation",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull(),
    inviterUserId: text("inviter_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    inviterMemberId: text("inviter_member_id").notNull(),
    targetUserId: text("target_user_id").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp" }),
    acceptedUserId: text("accepted_user_id").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    acceptedMemberId: text("accepted_member_id"),
  },
  (table) => [
    uniqueIndex("workspace_invitation_workspace_email_idx").on(
      table.workspaceId,
      table.email,
    ),
    check("workspace_invitation_role_check", sql`role IN ('admin', 'member')`),
  ],
);
export const workspaceShareDirectory = sqliteTable(
  "workspace_share_directory",
  {
    shareId: text("share_id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    memoryId: text("memory_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    index("workspace_share_directory_page_idx").on(
      table.workspaceId,
      table.createdAt,
      table.shareId,
    ),
  ],
);
export const workspaceAudit = sqliteTable("workspace_audit", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  subjectUserId: text("subject_user_id"),
  memberId: text("member_id"),
  action: text("action").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

// Epoch milliseconds; separate from Better Auth verification records so OAuth
// codes and refresh grants remain untouched by passwordless consumption.
export const passwordlessOtp = sqliteTable(
  "passwordless_otp",
  {
    email: text("email").primaryKey(),
    hash: text("hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
  },
  (table) => [index("passwordless_otp_expires_at_idx").on(table.expiresAt)],
);

export const passwordlessThrottle = sqliteTable(
  "passwordless_throttle",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    index("passwordless_throttle_expires_at_idx").on(table.expiresAt),
  ],
);

export const sendBudget = sqliteTable(
  "send_budget",
  {
    runId: text("run_id").primaryKey(),
    attempts: integer("attempts").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  () => [check("send_budget_attempts_check", sql`attempts BETWEEN 1 AND 12`)],
);
