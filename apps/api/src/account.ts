import {
  normalizeTenantId,
  type OpenMemoryPlan,
  type PlanLimits,
  type PlanUsageSnapshot,
} from "@openmemory/core";
import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { getGraph } from "./auth";
import { resolveOpenMemorySession } from "./better-auth";
import {
  authAccount,
  authSession,
  authUser,
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  workspace,
  workspaceInvitation,
  workspaceMember,
} from "./db/schema";
import type { Env } from "./env";
import {
  getPlanLimits,
  limitRequestUrl,
  nextUtcMidnightIso,
  PlanQuotaError,
  planErrorPayload,
  resolveTenantPlan,
  userPlan,
  utcDayKey,
  isMissingWorkspacePlanColumnError,
} from "./plans";
import {
  assertWorkspaceRequestOrigin,
  createWorkspaceInvitation,
  removeWorkspaceMembership,
  WorkspaceAccessError,
} from "./workspace-access";

type AccountResult =
  | { status: 200; body: AccountResponse }
  | { status: 200; body: AccountDeletionResult }
  | { status: 201; body: WorkspaceMemberResponse }
  | { status: 401; body: { error: "unauthorized" } }
  | { status: 409; body: { error: "account_confirmation_mismatch" } }
  | { status: 403; body: { error: "owner_member_required" } }
  | { status: 404; body: { error: "not_found" } }
  | { status: 429; body: ReturnType<typeof planErrorPayload> }
  | { status: 503; body: { error: "auth_db_unavailable" } };

type AccountContext =
  | {
      ok: true;
      db: ReturnType<typeof drizzle>;
      user: NonNullable<
        Awaited<ReturnType<typeof resolveOpenMemorySession>>
      >["user"];
      workspace: typeof workspace.$inferSelect;
    }
  | {
      ok: false;
      result:
        | { status: 401; body: { error: "unauthorized" } }
        | { status: 503; body: { error: "auth_db_unavailable" } };
    };

export type AccountResponse = {
  user: {
    id: string;
    email: string;
    name: string;
  };
  workspace: {
    id: string;
    name: string;
    plan: OpenMemoryPlan;
    tenantId: string;
    ownerUserId: string;
    createdAt: string;
    updatedAt: string;
  };
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  usage: PlanUsageSnapshot;
  limitRequestUrl?: string;
  members: WorkspaceMemberResponse[];
};

export type WorkspaceMemberResponse = {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  status: "active" | "invited";
  userId?: string;
  createdAt: string;
  updatedAt: string;
};

export type AccountDeletionResult = {
  userId: string;
  email: string;
  tenantId: string;
  controlPlane: {
    oauthAccessTokensDeleted: number;
    oauthRefreshTokensDeleted: number;
    oauthConsentsDeleted: number;
    oauthClientsDeleted: number;
    sessionsDeleted: number;
    authAccountsDeleted: number;
    ownedWorkspacesDeleted: number;
    workspaceMembershipsDeleted: number;
    userDeleted: boolean;
  };
  deletedAt: string;
};

export async function getAccount(env: Env, request: Request) {
  const context = await getAccountContext(env, request);
  if (!context.ok) {
    return context.result;
  }

  return {
    status: 200,
    body: await readAccount(env, context),
  } satisfies AccountResult;
}

export async function renameWorkspace(
  env: Env,
  request: Request,
  input: { name: string },
) {
  const context = await getAccountContext(env, request);
  if (!context.ok) {
    return context.result;
  }

  const name = normalizeWorkspaceName(input.name);
  const now = new Date();
  const [renamedWorkspace] = await context.db
    .update(workspace)
    .set({ name, updatedAt: now })
    .where(eq(workspace.id, context.workspace.id))
    .returning({
      id: workspace.id,
      ownerUserId: workspace.ownerUserId,
      name: workspace.name,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    });

  return {
    status: 200,
    body: await readAccount(env, {
      ...context,
      workspace: renamedWorkspace
        ? { ...renamedWorkspace, plan: context.workspace.plan }
        : context.workspace,
    }),
  } satisfies AccountResult;
}

export async function updateAccountProfile(
  env: Env,
  request: Request,
  input: { name: string },
) {
  const context = await getAccountContext(env, request);
  if (!context.ok) {
    return context.result;
  }

  const name = normalizeDisplayName(input.name);
  const now = new Date();
  const [updatedUser] = await context.db
    .update(authUser)
    .set({ name, updatedAt: now })
    .where(eq(authUser.id, context.user.id))
    .returning();

  return {
    status: 200,
    body: await readAccount(env, {
      ...context,
      user: {
        ...context.user,
        name: updatedUser?.name ?? name,
      },
    }),
  } satisfies AccountResult;
}

export async function inviteWorkspaceMember(
  env: Env,
  request: Request,
  input: { email: string; role?: string },
) {
  const context = await getAccountContext(env, request);
  if (!context.ok) {
    return context.result;
  }

  try {
    assertWorkspaceRequestOrigin(env, request);
    return {
      status: 201 as const,
      body: await createWorkspaceInvitation(
        env,
        context.user.id,
        context.workspace.id,
        input,
      ),
    };
  } catch (error) {
    if (error instanceof PlanQuotaError)
      return { status: error.status, body: planErrorPayload(env, error) };
    if (error instanceof WorkspaceAccessError)
      return { status: error.status, body: { error: error.error } };
    throw error;
  }
}

export async function removeWorkspaceMember(
  env: Env,
  request: Request,
  memberId: string,
) {
  const context = await getAccountContext(env, request);
  if (!context.ok) return context.result;
  try {
    assertWorkspaceRequestOrigin(env, request);
    await removeWorkspaceMembership(
      env,
      context.user.id,
      context.workspace.id,
      memberId,
    );
    return { status: 200 as const, body: await readAccount(env, context) };
  } catch (error) {
    if (error instanceof WorkspaceAccessError)
      return { status: error.status, body: { error: error.error } };
    throw error;
  }
}

export async function deleteAccountControlPlane(
  env: Env,
  request: Request,
  input: { confirmEmail: string; confirmTenantId: string; tenantId: string },
) {
  const context = await getAccountContext(env, request);
  if (!context.ok) {
    return context.result;
  }

  if (
    normalizeEmail(input.confirmEmail) !== normalizeEmail(context.user.email) ||
    normalizeTenantId(input.confirmTenantId) !== input.tenantId
  ) {
    return {
      status: 409,
      body: { error: "account_confirmation_mismatch" as const },
    } satisfies AccountResult;
  }

  const deletedAt = new Date().toISOString();
  const ownedWorkspaceRows = await context.db
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.ownerUserId, context.user.id));

  const ownedWorkspaceIds = ownedWorkspaceRows.map((row) => row.id);
  const membershipCondition =
    ownedWorkspaceIds.length > 0
      ? or(
          eq(workspaceMember.userId, context.user.id),
          inArray(workspaceMember.workspaceId, ownedWorkspaceIds),
        )
      : eq(workspaceMember.userId, context.user.id);

  const [
    ,
    oauthAccessTokensRows,
    oauthRefreshTokensRows,
    oauthConsentsRows,
    oauthClientsRows,
    sessionsRows,
    authAccountsRows,
    workspaceMembershipsRows,
  ] = await Promise.all([
    context.db.delete(deviceCode).where(eq(deviceCode.userId, context.user.id)),
    context.db
      .delete(oauthAccessToken)
      .where(eq(oauthAccessToken.userId, context.user.id))
      .returning({ id: oauthAccessToken.id }),
    context.db
      .delete(oauthRefreshToken)
      .where(eq(oauthRefreshToken.userId, context.user.id))
      .returning({ id: oauthRefreshToken.id }),
    context.db
      .delete(oauthConsent)
      .where(eq(oauthConsent.userId, context.user.id))
      .returning({ id: oauthConsent.id }),
    context.db
      .delete(oauthClient)
      .where(eq(oauthClient.userId, context.user.id))
      .returning({ id: oauthClient.id }),
    context.db
      .delete(authSession)
      .where(eq(authSession.userId, context.user.id))
      .returning({ id: authSession.id }),
    context.db
      .delete(authAccount)
      .where(eq(authAccount.userId, context.user.id))
      .returning({ id: authAccount.id }),
    context.db
      .delete(workspaceMember)
      .where(membershipCondition)
      .returning({ id: workspaceMember.id }),
  ]);

  const oauthAccessTokensDeleted = oauthAccessTokensRows.length;
  const oauthRefreshTokensDeleted = oauthRefreshTokensRows.length;
  const oauthConsentsDeleted = oauthConsentsRows.length;
  const oauthClientsDeleted = oauthClientsRows.length;
  const sessionsDeleted = sessionsRows.length;
  const authAccountsDeleted = authAccountsRows.length;
  const workspaceMembershipsDeleted = workspaceMembershipsRows.length;
  const ownedWorkspacesDeleted = (
    await context.db
      .delete(workspace)
      .where(eq(workspace.ownerUserId, context.user.id))
      .returning({ id: workspace.id })
  ).length;
  const userDeleted =
    (
      await context.db
        .delete(authUser)
        .where(eq(authUser.id, context.user.id))
        .returning({ id: authUser.id })
    ).length === 1;

  return {
    status: 200,
    body: {
      userId: context.user.id,
      email: context.user.email,
      tenantId: input.tenantId,
      controlPlane: {
        oauthAccessTokensDeleted,
        oauthRefreshTokensDeleted,
        oauthConsentsDeleted,
        oauthClientsDeleted,
        sessionsDeleted,
        authAccountsDeleted,
        ownedWorkspacesDeleted: Math.max(
          ownedWorkspacesDeleted,
          ownedWorkspaceRows.length,
        ),
        workspaceMembershipsDeleted,
        userDeleted,
      },
      deletedAt,
    },
  } satisfies AccountResult;
}

async function getAccountContext(
  env: Env,
  request: Request,
): Promise<AccountContext> {
  const session = await resolveOpenMemorySession(env, request);
  if (!session) {
    return {
      ok: false,
      result: { status: 401, body: { error: "unauthorized" } },
    };
  }
  if (!env.AUTH_DB) {
    return {
      ok: false,
      result: { status: 503, body: { error: "auth_db_unavailable" } },
    };
  }

  const db = drizzle(env.AUTH_DB);
  const accountWorkspace = await ensureWorkspace(env, db, {
    email: session.user.email,
    name: session.user.name,
    userId: session.user.id,
  });

  return {
    ok: true,
    db,
    user: session.user,
    workspace: accountWorkspace,
  };
}

// Pre-0009 Drizzle projection used only while a deploy races ahead of D1
// migration 0009 (which adds workspace.plan). Keeps queries typed in Drizzle.
const legacyWorkspace = sqliteTable("workspace", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

async function ensureWorkspace(
  env: Env,
  db: ReturnType<typeof drizzle>,
  user: { email: string; name: string; userId: string },
) {
  let existing: typeof workspace.$inferSelect | undefined;
  let hasPlanColumn = true;
  try {
    const rows = await db
      .select()
      .from(workspace)
      .where(eq(workspace.ownerUserId, user.userId))
      .limit(1);
    existing = rows[0];
  } catch (error) {
    if (!isMissingWorkspacePlanColumnError(error)) {
      throw error;
    }
    hasPlanColumn = false;
    const rows = await db
      .select({
        id: workspace.id,
        ownerUserId: workspace.ownerUserId,
        name: workspace.name,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      })
      .from(workspace)
      .where(eq(workspace.ownerUserId, user.userId))
      .limit(1);
    if (rows[0]) {
      existing = {
        ...rows[0],
        plan: userPlan(env, user.email),
      };
    }
  }

  if (existing) {
    await ensureOwnerMember(db, existing.id, user);
    return existing;
  }

  const now = new Date();
  const id = crypto.randomUUID();
  const name = `${user.name || user.email}'s workspace`;
  const plan = userPlan(env, user.email);
  if (hasPlanColumn) {
    try {
      const [created] = await db
        .insert(workspace)
        .values({
          id,
          ownerUserId: user.userId,
          name,
          plan,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await ensureOwnerMember(db, created.id, user);
      return created;
    } catch (error) {
      if (!isMissingWorkspacePlanColumnError(error)) {
        throw error;
      }
    }
  }

  const [created] = await db
    .insert(legacyWorkspace)
    .values({
      id,
      ownerUserId: user.userId,
      name,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const workspaceRow: typeof workspace.$inferSelect = {
    ...created,
    plan,
  };
  await ensureOwnerMember(db, workspaceRow.id, user);
  return workspaceRow;
}

async function ensureOwnerMember(
  db: ReturnType<typeof drizzle>,
  workspaceId: string,
  user: { email: string; name: string; userId: string },
) {
  const now = new Date();
  const [existing] = await db
    .select()
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(workspaceMember.userId, user.userId),
      ),
    )
    // Preserve the accepted membership instance; historical duplicates stay inactive.
    .orderBy(
      sql`${workspaceMember.acceptedAt} IS NULL`,
      asc(workspaceMember.id),
    )
    .limit(1);

  if (existing) {
    if (
      existing.role === "owner" &&
      existing.status === "active" &&
      existing.acceptedAt !== null &&
      existing.userId === user.userId
    ) {
      return;
    }
    await db
      .update(workspaceMember)
      .set({
        role: "owner",
        status: "active",
        acceptedAt: existing.acceptedAt ?? now,
        userId: user.userId,
        updatedAt: now,
      })
      .where(eq(workspaceMember.id, existing.id));
    return;
  }

  // Match migration repair atomically: never bypass a historical email collision.
  const inserted = await db
    .insert(workspaceMember)
    .select((qb) =>
      qb
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as("id"),
          workspaceId: workspace.id,
          userId: authUser.id,
          email: sql<string>`lower(${authUser.email})`.as("email"),
          role: sql<string>`'owner'`.as("role"),
          status: sql<string>`'active'`.as("status"),
          acceptedAt: sql<Date>`unixepoch()`.as("accepted_at"),
          createdAt: sql<Date>`unixepoch()`.as("created_at"),
          updatedAt: sql<Date>`unixepoch()`.as("updated_at"),
        })
        .from(workspace)
        .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
        .where(
          and(
            eq(workspace.id, workspaceId),
            eq(authUser.id, user.userId),
            notExists(
              qb
                .select({ one: sql`1` })
                .from(workspaceMember)
                .where(
                  and(
                    eq(workspaceMember.workspaceId, workspace.id),
                    eq(workspaceMember.userId, authUser.id),
                  ),
                ),
            ),
            notExists(
              qb
                .select({ one: sql`1` })
                .from(workspaceMember)
                .where(
                  and(
                    eq(workspaceMember.workspaceId, workspace.id),
                    eq(
                      sql`lower(${workspaceMember.email})`,
                      sql`lower(${authUser.email})`,
                    ),
                  ),
                ),
            ),
          ),
        ),
    )
    .returning({ id: workspaceMember.id });
  if (!inserted.length) {
    throw new WorkspaceAccessError(409, "owner_membership_conflict");
  }
}

async function readAccount(
  env: Env,
  context: Extract<AccountContext, { ok: true }>,
): Promise<AccountResponse> {
  const tenantId = normalizeTenantId(context.user.id) ?? context.user.id;
  const now = new Date();
  const [members, activeClients, plan, graphUsage, pendingInvitations] =
    await Promise.all([
      context.db
        .select()
        .from(workspaceMember)
        .where(eq(workspaceMember.workspaceId, context.workspace.id)),
      context.db
        .select({ clientId: oauthClient.clientId })
        .from(oauthClient)
        .where(
          and(
            eq(oauthClient.userId, context.user.id),
            eq(oauthClient.disabled, false),
          ),
        ),
      resolveTenantPlan(env, {
        userId: context.user.id,
        email: context.user.email,
        workspacePlan: context.workspace.plan,
      }),
      env.MEMORY_GRAPHS
        ? getGraph(env, tenantId).getUsageSnapshot()
        : Promise.resolve({
            activeMemories: 0,
            dailyWrites: 0,
            dailyRecalls: 0,
            dailyExports: 0,
            dayUtc: utcDayKey(),
            resetsAt: nextUtcMidnightIso(),
          }),
      context.db
        .select({ count: count() })
        .from(workspaceInvitation)
        .where(
          and(
            eq(workspaceInvitation.workspaceId, context.workspace.id),
            isNull(workspaceInvitation.acceptedAt),
            gt(workspaceInvitation.expiresAt, now),
          ),
        )
        .then(([pendingRow]) => Number(pendingRow?.count ?? 0))
        .catch(() => 0),
    ]);
  const limits = getPlanLimits(plan);
  const requestUrl = limitRequestUrl(env);
  const activeMembers = members.filter(
    (member) => member.acceptedAt !== null || member.status === "active",
  ).length;

  return {
    user: {
      id: context.user.id,
      email: context.user.email,
      name: context.user.name,
    },
    workspace: {
      id: context.workspace.id,
      name: context.workspace.name,
      plan,
      tenantId,
      ownerUserId: context.workspace.ownerUserId,
      createdAt: toIso(context.workspace.createdAt),
      updatedAt: toIso(context.workspace.updatedAt),
    },
    plan,
    limits,
    usage: {
      ...graphUsage,
      oauthClients: activeClients.length,
      workspaceMembers: activeMembers + pendingInvitations,
    },
    ...(requestUrl ? { limitRequestUrl: requestUrl } : {}),
    members: members
      .map(serializeMember)
      .sort((left, right) => roleRank(left.role) - roleRank(right.role)),
  };
}

function serializeMember(
  member: typeof workspaceMember.$inferSelect,
): WorkspaceMemberResponse {
  return {
    id: member.id,
    email: member.email,
    role: member.role as WorkspaceMemberResponse["role"],
    status: member.status as WorkspaceMemberResponse["status"],
    ...(member.userId ? { userId: member.userId } : {}),
    createdAt: toIso(member.createdAt),
    updatedAt: toIso(member.updatedAt),
  };
}

function roleRank(role: string) {
  return role === "owner" ? 0 : role === "admin" ? 1 : 2;
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function normalizeWorkspaceName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

function normalizeDisplayName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

function toIso(value: Date | number | string) {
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
