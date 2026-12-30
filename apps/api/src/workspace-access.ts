import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import {
  authUser,
  workspace,
  workspaceInvitation,
  workspaceMember,
} from "./db/schema";
import type { Env } from "./env";
import {
  getPlanLimits,
  PlanQuotaError,
  resolveWorkspaceOwnerPlan,
} from "./plans";
import { isLocalHostname } from "./utils";

export type WorkspaceRole = "owner" | "admin" | "member";
export type WorkspaceAccess = {
  workspaceId: string;
  ownerUserId: string;
  memberId: string;
  role: WorkspaceRole;
};
export class WorkspaceAccessError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 415 | 503,
    public error: string,
  ) {
    super(error);
  }
}
function primary(env: Env) {
  if (!env.AUTH_DB) throw new WorkspaceAccessError(503, "auth_db_unavailable");
  return env.AUTH_DB;
}
const TEXT_ENCODER = new TextEncoder();
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, value) =>
  value.toString(16).padStart(2, "0"),
);

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += HEX_BYTE_TABLE[byte];
  }
  return out;
}

const ownerUser = alias(authUser, "owner");

export async function getWorkspaceAccess(
  env: Env,
  actorId: string,
  workspaceId: string,
): Promise<WorkspaceAccess | undefined> {
  const [row] = await drizzle(primary(env))
    .select({
      workspaceId: workspace.id,
      ownerUserId: workspace.ownerUserId,
      memberId: sql<string>`${workspaceMember.id}`.as("member_id"),
      role: sql<WorkspaceRole>`CASE WHEN ${workspace.ownerUserId} = ${workspaceMember.userId} THEN 'owner' ELSE ${workspaceMember.role} END`.as(
        "role",
      ),
    })
    .from(workspace)
    .innerJoin(ownerUser, eq(ownerUser.id, workspace.ownerUserId))
    .innerJoin(workspaceMember, eq(workspaceMember.workspaceId, workspace.id))
    .innerJoin(authUser, eq(authUser.id, workspaceMember.userId))
    .where(
      and(
        eq(workspaceMember.userId, actorId),
        eq(workspace.id, workspaceId),
        eq(workspaceMember.status, "active"),
        isNotNull(workspaceMember.acceptedAt),
        or(
          eq(workspaceMember.userId, workspace.ownerUserId),
          inArray(workspaceMember.role, ["admin", "member"]),
        ),
      ),
    )
    .limit(1);
  return row;
}
async function requireAccess(env: Env, actorId: string, workspaceId: string) {
  const access = await getWorkspaceAccess(env, actorId, workspaceId);
  if (!access) throw new WorkspaceAccessError(404, "not_found");
  return access;
}
// Repeated inside mutation statements: preflight reads alone cannot authorize a write.
const authorityWorkspace = alias(workspace, "w");
const authorityActor = alias(workspaceMember, "a");
const authorityActorUser = alias(authUser, "au");
type Orm = ReturnType<typeof drizzle>;
function authorityExists(
  orm: Orm,
  actor: { workspaceId: SQLWrapper | string; userId: string; memberId: string },
  // What lets a non-owner act, e.g. an admin over a plain member.
  delegate: SQL,
) {
  return exists(
    orm
      .select({ one: sql`1` })
      .from(authorityWorkspace)
      .innerJoin(ownerUser, eq(ownerUser.id, authorityWorkspace.ownerUserId))
      .innerJoin(
        authorityActor,
        eq(authorityActor.workspaceId, authorityWorkspace.id),
      )
      .innerJoin(
        authorityActorUser,
        eq(authorityActorUser.id, authorityActor.userId),
      )
      .where(
        and(
          eq(authorityWorkspace.id, actor.workspaceId),
          eq(authorityActor.userId, actor.userId),
          eq(authorityActor.id, actor.memberId),
          eq(authorityActor.status, "active"),
          isNotNull(authorityActor.acceptedAt),
          or(
            eq(authorityWorkspace.ownerUserId, authorityActor.userId),
            delegate,
          ),
        ),
      ),
  );
}
// An admin may act only when the target row's role is "member".
const adminOver = (targetRole: string | SQLWrapper) =>
  and(eq(authorityActor.role, "admin"), sql`${targetRole} = 'member'`)!;
function requireRole(role: string): asserts role is "admin" | "member" {
  if (role !== "admin" && role !== "member")
    throw new WorkspaceAccessError(400, "invalid_role");
}
function isLocalOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === origin &&
      isLocalHostname(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function matchesConfiguredOrigin(
  candidate: string | undefined,
  origin: string,
): boolean {
  const trimmed = candidate?.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).origin === origin;
  } catch {
    return false;
  }
}

function matchesAllowlistedOrigin(env: Env, origin: string): boolean {
  if (
    matchesConfiguredOrigin(env.OPENMEMORY_BASE_URL, origin) ||
    matchesConfiguredOrigin(env.BETTER_AUTH_URL, origin)
  ) {
    return true;
  }
  const raw = env.OPENMEMORY_CORS_ALLOWED_ORIGINS;
  if (!raw) return false;
  let start = 0;
  while (start <= raw.length) {
    const comma = raw.indexOf(",", start);
    const end = comma === -1 ? raw.length : comma;
    if (end > start && matchesConfiguredOrigin(raw.slice(start, end), origin)) {
      return true;
    }
    if (comma === -1) break;
    start = comma + 1;
  }
  return false;
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  if (header === "application/json") return true;
  const semi = header.indexOf(";");
  const mediaType = (semi === -1 ? header : header.slice(0, semi)).trim();
  return (
    mediaType === "application/json" ||
    mediaType.toLowerCase() === "application/json"
  );
}

export function assertWorkspaceRequestOrigin(
  env: Env,
  request: Request,
  options: { requireJson?: boolean } = {},
) {
  if (request.headers.get("sec-fetch-site") === "cross-site")
    throw new WorkspaceAccessError(403, "invalid_origin");

  const origin = request.headers.get("origin");
  if (origin !== null) {
    const url = new URL(request.url);
    if (origin !== url.origin) {
      const isLocalRequest = isLocalHostname(url.hostname);
      const originAllowed =
        (isLocalRequest &&
          (origin === "http://127.0.0.1:54152" ||
            origin === "http://localhost:54152" ||
            isLocalOrigin(origin))) ||
        matchesAllowlistedOrigin(env, origin);
      if (!originAllowed) throw new WorkspaceAccessError(403, "invalid_origin");
    }
  }

  const requireJson = options.requireJson ?? true;
  const method = request.method;
  if (
    requireJson &&
    (method === "POST" || method === "PUT" || method === "PATCH") &&
    !isJsonContentType(request.headers.get("content-type"))
  )
    throw new WorkspaceAccessError(415, "json_required");
}
export async function listWorkspaces(env: Env, actorId: string) {
  return drizzle(primary(env))
    .select({
      id: workspace.id,
      name: workspace.name,
      ownerUserId: workspace.ownerUserId,
      memberId: sql<string>`${workspaceMember.id}`.as("member_id"),
      role: sql<WorkspaceRole>`CASE WHEN ${workspace.ownerUserId} = ${workspaceMember.userId} THEN 'owner' ELSE ${workspaceMember.role} END`.as(
        "role",
      ),
    })
    .from(workspace)
    .innerJoin(ownerUser, eq(ownerUser.id, workspace.ownerUserId))
    .innerJoin(workspaceMember, eq(workspaceMember.workspaceId, workspace.id))
    .innerJoin(authUser, eq(authUser.id, workspaceMember.userId))
    .where(
      and(
        eq(workspaceMember.userId, actorId),
        eq(workspaceMember.status, "active"),
        isNotNull(workspaceMember.acceptedAt),
        or(
          eq(workspaceMember.userId, workspace.ownerUserId),
          inArray(workspaceMember.role, ["admin", "member"]),
        ),
      ),
    )
    .orderBy(asc(workspace.id));
}
export async function listWorkspaceMembers(
  env: Env,
  actorId: string,
  workspaceId: string,
) {
  const access = await requireAccess(env, actorId, workspaceId);
  const rows = await drizzle(primary(env))
    .select({
      id: workspaceMember.id,
      userId: workspaceMember.userId,
      email: workspaceMember.email,
      role: workspaceMember.role,
      status: workspaceMember.status,
      acceptedAt: workspaceMember.acceptedAt,
      name: authUser.name,
    })
    .from(workspaceMember)
    .leftJoin(authUser, eq(authUser.id, workspaceMember.userId))
    .where(eq(workspaceMember.workspaceId, workspaceId))
    .orderBy(asc(workspaceMember.id));
  const current = await requireAccess(env, actorId, workspaceId);
  if (current.memberId !== access.memberId)
    throw new WorkspaceAccessError(404, "not_found");
  return rows.map(({ email, acceptedAt, role, ...member }) => ({
    ...member,
    role: role as WorkspaceRole,
    acceptedAt: acceptedAt ? Math.floor(acceptedAt.getTime() / 1000) : null,
    ...(current.role !== "member" ? { email } : {}),
  }));
}
async function countWorkspaceSeats(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  nowDate: Date,
  excludeEmail: string,
): Promise<number> {
  const [[memberCountRow], [pendingCountRow]] = await Promise.all([
    orm
      .select({ count: count() })
      .from(workspaceMember)
      .where(
        and(
          eq(workspaceMember.workspaceId, workspaceId),
          isNotNull(workspaceMember.acceptedAt),
        ),
      ),
    orm
      .select({ count: count() })
      .from(workspaceInvitation)
      .where(
        and(
          eq(workspaceInvitation.workspaceId, workspaceId),
          isNull(workspaceInvitation.acceptedAt),
          gt(workspaceInvitation.expiresAt, nowDate),
          ne(sql`lower(${workspaceInvitation.email})`, excludeEmail),
        ),
      ),
  ]);
  return (
    Number(memberCountRow?.count ?? 0) + Number(pendingCountRow?.count ?? 0)
  );
}
async function digest(token: string) {
  return bytesToHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(token)),
    ),
  );
}
export async function createWorkspaceInvitation(
  env: Env,
  actorId: string,
  workspaceId: string,
  input: { email: string; role?: string },
) {
  const role = input.role ?? "member";
  requireRole(role);
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254)
    throw new WorkspaceAccessError(400, "invalid_email");
  const access = await requireAccess(env, actorId, workspaceId);
  if (
    access.role !== "owner" &&
    !(access.role === "admin" && role === "member")
  )
    throw new WorkspaceAccessError(403, "forbidden");
  const db = primary(env);
  const orm = drizzle(db);
  const [existing] = await orm
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        eq(sql`lower(${workspaceMember.email})`, email),
        isNotNull(workspaceMember.acceptedAt),
      ),
    )
    .limit(1);
  if (existing) throw new WorkspaceAccessError(409, "already_member");
  const now = Math.floor(Date.now() / 1000);
  const nowDate = new Date(now * 1000);
  const [ownerPlan, usedSeats] = await Promise.all([
    resolveWorkspaceOwnerPlan(env, workspaceId),
    countWorkspaceSeats(orm, workspaceId, nowDate, email),
  ]);
  const limits = getPlanLimits(ownerPlan);
  if (usedSeats >= limits.maxWorkspaceMembers) {
    throw new PlanQuotaError({
      status: 429,
      code: "workspace_member_limit_exceeded",
      message: `Workspace member limit (${limits.maxWorkspaceMembers}) reached for ${ownerPlan} plan.`,
      plan: ownerPlan,
      limit: limits.maxWorkspaceMembers,
      used: usedSeats,
    });
  }
  const invitationId = crypto.randomUUID();
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await digest(token),
    expires = now + 7 * 86400;
  const pendingAdmin = alias(workspaceInvitation, "pending");
  const pendingWorkspace = alias(workspace, "pw");
  const guards = and(
    authorityExists(
      orm,
      { workspaceId, userId: actorId, memberId: access.memberId },
      adminOver(role),
    ),
    notExists(
      orm
        .select({ one: sql`1` })
        .from(pendingAdmin)
        .innerJoin(
          pendingWorkspace,
          eq(pendingWorkspace.id, pendingAdmin.workspaceId),
        )
        .where(
          and(
            eq(pendingAdmin.workspaceId, workspaceId),
            eq(pendingAdmin.email, email),
            eq(pendingAdmin.role, "admin"),
            ne(pendingWorkspace.ownerUserId, actorId),
          ),
        ),
    ),
    notExists(
      orm
        .select({ one: sql`1` })
        .from(workspaceMember)
        .where(
          and(
            eq(workspaceMember.workspaceId, workspaceId),
            eq(sql`lower(${workspaceMember.email})`, email),
            isNotNull(workspaceMember.acceptedAt),
          ),
        ),
    ),
  );
  const acceptedSeats = orm
    .select({ n: count() })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, workspaceId),
        isNotNull(workspaceMember.acceptedAt),
      ),
    );
  const pendingSeats = orm
    .select({ n: count() })
    .from(workspaceInvitation)
    .where(
      and(
        eq(workspaceInvitation.workspaceId, workspaceId),
        isNull(workspaceInvitation.acceptedAt),
        gt(workspaceInvitation.expiresAt, nowDate),
        ne(sql`lower(${workspaceInvitation.email})`, email),
      ),
    );
  const seatGuard = gt(
    sql`${limits.maxWorkspaceMembers}`,
    sql`(${acceptedSeats}) + (${pendingSeats})`,
  );
  // Both statements run in one D1 batch, so the replace stays atomic.
  const result = await orm.batch([
    orm
      .delete(workspaceInvitation)
      .where(
        and(
          eq(workspaceInvitation.workspaceId, workspaceId),
          eq(workspaceInvitation.email, email),
          isNull(workspaceInvitation.acceptedAt),
          guards,
        ),
      ),
    orm
      .insert(workspaceInvitation)
      .select((qb) =>
        qb
          .select({
            id: sql<string>`${invitationId}`.as("id"),
            workspaceId: sql<string>`${workspaceId}`.as("workspace_id"),
            email: sql<string>`${email}`.as("email"),
            role: sql<string>`${role}`.as("role"),
            tokenHash: sql<string>`${hash}`.as("token_hash"),
            inviterUserId: sql<string>`${actorId}`.as("inviter_user_id"),
            inviterMemberId: sql<string>`${access.memberId}`.as(
              "inviter_member_id",
            ),
            targetUserId: sql<string | null>`(${qb
              .select({ id: authUser.id })
              .from(authUser)
              .where(eq(sql`lower(${authUser.email})`, email))})`.as(
              "target_user_id",
            ),
            expiresAt: sql<Date>`${expires}`.as("expires_at"),
            createdAt: sql<Date>`${now}`.as("created_at"),
            acceptedAt: sql<Date | null>`NULL`.as("accepted_at"),
            acceptedUserId: sql<string | null>`NULL`.as("accepted_user_id"),
            acceptedMemberId: sql<string | null>`NULL`.as("accepted_member_id"),
          })
          .from(workspace)
          .where(and(eq(workspace.id, workspaceId), guards, seatGuard)),
      )
      .returning({ id: workspaceInvitation.id }),
  ]);
  if (!result[1].length) {
    const currentSeats = await countWorkspaceSeats(
      orm,
      workspaceId,
      nowDate,
      email,
    );
    if (currentSeats >= limits.maxWorkspaceMembers) {
      throw new PlanQuotaError({
        status: 429,
        code: "workspace_member_limit_exceeded",
        message: `Workspace member limit (${limits.maxWorkspaceMembers}) reached for ${ownerPlan} plan.`,
        plan: ownerPlan,
        limit: limits.maxWorkspaceMembers,
        used: currentSeats,
      });
    }
    throw new WorkspaceAccessError(409, "invitation_conflict");
  }
  return {
    id: invitationId,
    invitationId,
    token,
    expiresAt: new Date(expires * 1000).toISOString(),
    email,
    role,
    status: "invited" as const,
    createdAt: new Date(now * 1000).toISOString(),
    updatedAt: new Date(now * 1000).toISOString(),
  };
}
export async function acceptWorkspaceInvitation(
  env: Env,
  actorId: string,
  invitationId: string,
  token: string,
) {
  if (!HEX_TOKEN_PATTERN.test(token))
    throw new WorkspaceAccessError(404, "not_found");
  const hash = await digest(token),
    memberId = crypto.randomUUID(),
    now = Math.floor(Date.now() / 1000);
  const orm = drizzle(primary(env));
  const invitee = alias(authUser, "u");
  const inviter = alias(workspaceMember, "a");
  const inviterUser = alias(authUser, "au");
  const inviterWorkspace = alias(workspace, "w");
  const existingMember = alias(workspaceMember, "m");
  const [row] = await orm
    .update(workspaceInvitation)
    .set({
      acceptedAt: new Date(now * 1000),
      acceptedUserId: actorId,
      acceptedMemberId: memberId,
    })
    .where(
      and(
        eq(workspaceInvitation.id, invitationId),
        eq(workspaceInvitation.tokenHash, hash),
        isNull(workspaceInvitation.acceptedAt),
        gt(workspaceInvitation.expiresAt, new Date(now * 1000)),
        exists(
          orm
            .select({ one: sql`1` })
            .from(invitee)
            .where(
              and(
                eq(invitee.id, actorId),
                eq(sql`lower(${invitee.email})`, workspaceInvitation.email),
                or(
                  isNull(workspaceInvitation.targetUserId),
                  eq(workspaceInvitation.targetUserId, invitee.id),
                ),
              ),
            ),
        ),
        exists(
          orm
            .select({ one: sql`1` })
            .from(inviterWorkspace)
            .innerJoin(
              ownerUser,
              eq(ownerUser.id, inviterWorkspace.ownerUserId),
            )
            .innerJoin(inviter, eq(inviter.workspaceId, inviterWorkspace.id))
            .innerJoin(inviterUser, eq(inviterUser.id, inviter.userId))
            .where(
              and(
                eq(inviterWorkspace.id, workspaceInvitation.workspaceId),
                eq(inviter.id, workspaceInvitation.inviterMemberId),
                eq(inviter.userId, workspaceInvitation.inviterUserId),
                isNotNull(inviter.acceptedAt),
                eq(inviter.status, "active"),
                or(
                  eq(inviterWorkspace.ownerUserId, inviter.userId),
                  and(
                    eq(inviter.role, "admin"),
                    eq(workspaceInvitation.role, "member"),
                  ),
                ),
              ),
            ),
        ),
        notExists(
          orm
            .select({ one: sql`1` })
            .from(existingMember)
            .where(
              and(
                eq(existingMember.workspaceId, workspaceInvitation.workspaceId),
                eq(existingMember.userId, actorId),
                isNotNull(existingMember.acceptedAt),
              ),
            ),
        ),
      ),
    )
    .returning({ workspaceId: workspaceInvitation.workspaceId });
  if (!row) throw new WorkspaceAccessError(404, "not_found");
  const access = await getWorkspaceAccess(env, actorId, row.workspaceId);
  if (!access || access.memberId !== memberId)
    throw new WorkspaceAccessError(409, "membership_changed");
  return access;
}
export async function revokeWorkspaceInvitation(
  env: Env,
  actorId: string,
  workspaceId: string,
  invitationId: string,
) {
  const access = await requireAccess(env, actorId, workspaceId);
  const orm = drizzle(primary(env));
  const [row] = await orm
    .delete(workspaceInvitation)
    .where(
      and(
        eq(workspaceInvitation.id, invitationId),
        eq(workspaceInvitation.workspaceId, workspaceId),
        isNull(workspaceInvitation.acceptedAt),
        authorityExists(
          orm,
          { workspaceId, userId: actorId, memberId: access.memberId },
          adminOver(workspaceInvitation.role),
        ),
      ),
    )
    .returning({ id: workspaceInvitation.id });
  if (!row) throw new WorkspaceAccessError(404, "not_found");
  return { revoked: true };
}
export async function changeWorkspaceMemberRole(
  env: Env,
  actorId: string,
  workspaceId: string,
  memberId: string,
  role: string,
) {
  requireRole(role);
  const access = await requireAccess(env, actorId, workspaceId);
  if (access.role !== "owner") throw new WorkspaceAccessError(403, "forbidden");
  const orm = drizzle(primary(env));
  const updated = await orm
    .update(workspaceMember)
    .set({ role, updatedAt: sql`unixepoch()` })
    .where(
      and(
        eq(workspaceMember.id, memberId),
        eq(workspaceMember.workspaceId, workspaceId),
        isNotNull(workspaceMember.acceptedAt),
        ne(
          workspaceMember.userId,
          orm
            .select({ ownerUserId: workspace.ownerUserId })
            .from(workspace)
            .where(eq(workspace.id, workspaceId)),
        ),
        authorityExists(
          orm,
          { workspaceId, userId: actorId, memberId: access.memberId },
          adminOver("admin"),
        ),
      ),
    )
    .returning({ id: workspaceMember.id });
  if (!updated.length)
    throw new WorkspaceAccessError(403, "owner_member_required");
  return { updated: true };
}
export async function removeWorkspaceMembership(
  env: Env,
  actorId: string,
  workspaceId: string,
  memberId: string,
) {
  const access = await requireAccess(env, actorId, workspaceId);
  const orm = drizzle(primary(env));
  const actor = { workspaceId, userId: actorId, memberId: access.memberId };
  const [row] = await orm
    .delete(workspaceMember)
    .where(
      and(
        eq(workspaceMember.id, memberId),
        eq(workspaceMember.workspaceId, workspaceId),
        ne(
          sql`COALESCE(${workspaceMember.userId}, '')`,
          orm
            .select({ ownerUserId: workspace.ownerUserId })
            .from(workspace)
            .where(eq(workspace.id, workspaceId)),
        ),
        or(
          authorityExists(orm, actor, adminOver(workspaceMember.role)),
          and(
            eq(workspaceMember.id, access.memberId),
            eq(workspaceMember.userId, actorId),
            // Members may leave: any accepted active role is enough to remove oneself.
            authorityExists(
              orm,
              actor,
              inArray(authorityActor.role, ["admin", "member"]),
            ),
          ),
        ),
      ),
    )
    .returning({ id: workspaceMember.id });
  if (!row) throw new WorkspaceAccessError(403, "owner_member_required");
  return { removed: true };
}
export async function deleteWorkspace(
  env: Env,
  actorId: string,
  workspaceId: string,
  input: { confirmWorkspaceId: string; confirmName: string },
) {
  const access = await requireAccess(env, actorId, workspaceId);
  if (access.role !== "owner") throw new WorkspaceAccessError(403, "forbidden");
  if (input.confirmWorkspaceId !== workspaceId)
    throw new WorkspaceAccessError(409, "workspace_confirmation_mismatch");
  const orm = drizzle(primary(env));
  const [stored] = await orm
    .select({ plan: workspace.plan })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1);
  const remove = orm
    .delete(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.name, input.confirmName),
        eq(workspace.ownerUserId, actorId),
        authorityExists(
          orm,
          { workspaceId, userId: actorId, memberId: access.memberId },
          adminOver("admin"),
        ),
      ),
    )
    .returning({ id: workspace.id });
  // The owner's plan is stored on the workspace. Account reads create an empty
  // replacement on the free plan, so a Pro owner gets theirs here, in the same
  // transaction. It adds nothing when the delete matched no row.
  const now = Math.floor(Date.now() / 1000);
  const [[row]] =
    stored?.plan === "pro"
      ? await orm.batch([
          remove,
          orm.insert(workspace).select(
            orm
              .select({
                id: sql<string>`${crypto.randomUUID()}`.as("id"),
                ownerUserId: authUser.id,
                name: sql<string>`coalesce(nullif(${authUser.name}, ''), ${authUser.email}) || '''s workspace'`.as(
                  "name",
                ),
                plan: sql<string>`'pro'`.as("plan"),
                createdAt: sql<Date>`${now}`.as("created_at"),
                updatedAt: sql<Date>`${now}`.as("updated_at"),
              })
              .from(authUser)
              .where(
                and(
                  eq(authUser.id, actorId),
                  notExists(
                    orm
                      .select({ id: workspace.id })
                      .from(workspace)
                      .where(eq(workspace.ownerUserId, actorId)),
                  ),
                ),
              ),
          ),
        ])
      : [await remove];
  if (!row)
    throw new WorkspaceAccessError(409, "workspace_confirmation_mismatch");
  return { deleted: true, workspaceId };
}
