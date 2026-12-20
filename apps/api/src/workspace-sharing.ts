import { normalizeTenantId } from "@openmemory/core";
import { and, asc, eq, gt, isNotNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { workspaceMember, workspaceShareDirectory } from "./db/schema";
import type { Env } from "./env";
import { getWorkspaceAccess, WorkspaceAccessError } from "./workspace-access";

export type SharedMemory = {
  shareId: string;
  workspaceId: string;
  ownerUserId: string;
  memoryId: string;
  content: string;
  type: string;
  tags: string[];
};
type DirectoryRow = {
  shareId: string;
  workspaceId: string;
  ownerUserId: string;
  memoryId: string;
  createdAt: Date;
};
type SharedPageInput = { limit?: number; cursor?: string; q?: string };
function database(env: Env) {
  if (!env.AUTH_DB) throw new WorkspaceAccessError(503, "auth_db_unavailable");
  return env.AUTH_DB;
}
async function requireMembership(
  env: Env,
  actorId: string,
  workspaceId: string,
) {
  const access = await getWorkspaceAccess(env, actorId, workspaceId);
  if (!access) throw new WorkspaceAccessError(404, "not_found");
  return access;
}
function ownerGraph(env: Env, ownerId: string) {
  const tenantId = normalizeTenantId(ownerId);
  if (!tenantId) throw new WorkspaceAccessError(404, "not_found");
  return env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
}

async function authorizeRow(env: Env, actorId: string, row: DirectoryRow) {
  const reader = await getWorkspaceAccess(env, actorId, row.workspaceId);
  const owner = await getWorkspaceAccess(env, row.ownerUserId, row.workspaceId);
  if (!reader || !owner) return undefined;
  const graph = ownerGraph(env, row.ownerUserId);
  const grant = await graph.readMemoryShare(row.shareId, row.workspaceId);
  if (
    !grant ||
    grant.ownerMembershipId !== owner.memberId ||
    grant.memoryId !== row.memoryId
  )
    return undefined;
  const currentReader = await getWorkspaceAccess(env, actorId, row.workspaceId);
  const currentOwner = await getWorkspaceAccess(
    env,
    row.ownerUserId,
    row.workspaceId,
  );
  if (
    currentReader?.memberId !== reader.memberId ||
    currentOwner?.memberId !== owner.memberId
  )
    return undefined;
  const current = await graph.readMemoryShare(row.shareId, row.workspaceId);
  if (
    !current ||
    current.ownerMembershipId !== owner.memberId ||
    current.generation !== grant.generation ||
    current.memoryId !== row.memoryId
  )
    return undefined;
  return {
    shareId: current.shareId,
    workspaceId: current.workspaceId,
    ownerUserId: row.ownerUserId,
    memoryId: current.memoryId,
    content: current.content,
    type: current.type,
    tags: current.tags,
  } satisfies SharedMemory;
}

export async function createSharedMemory(
  env: Env,
  actorId: string,
  workspaceId: string,
  input: { memoryId: string; requestId: string },
) {
  const graph = ownerGraph(env, actorId);
  const generation = await graph.getIngestionGeneration();
  const access = await requireMembership(env, actorId, workspaceId);
  const grant = await graph.createMemoryShare({
    ...input,
    workspaceId,
    ownerMembershipId: access.memberId,
    generation,
  });
  const current = await requireMembership(env, actorId, workspaceId);
  if (current.memberId !== access.memberId)
    throw new WorkspaceAccessError(409, "membership_changed");
  await drizzle(database(env))
    .insert(workspaceShareDirectory)
    .select((qb) =>
      qb
        .select({
          shareId: sql<string>`${grant.shareId}`.as("share_id"),
          ownerUserId: sql<string>`${actorId}`.as("owner_user_id"),
          workspaceId: sql<string>`${workspaceId}`.as("workspace_id"),
          memoryId: sql<string>`${grant.memoryId}`.as("memory_id"),
          createdAt: sql<Date>`${Math.floor(Date.now() / 1000)}`.as(
            "created_at",
          ),
        })
        .from(workspaceMember)
        .where(
          and(
            eq(workspaceMember.id, access.memberId),
            eq(workspaceMember.workspaceId, workspaceId),
            eq(workspaceMember.userId, actorId),
            eq(workspaceMember.status, "active"),
            isNotNull(workspaceMember.acceptedAt),
          ),
        ),
    )
    .onConflictDoNothing({ target: workspaceShareDirectory.shareId });
  const item = await readSharedMemory(env, actorId, workspaceId, grant.shareId);
  if (!item) throw new WorkspaceAccessError(409, "share_unavailable");
  return item;
}

export async function revokeSharedMemory(
  env: Env,
  actorId: string,
  workspaceId: string,
  shareId: string,
) {
  await ownerGraph(env, actorId).revokeMemoryShare(shareId, workspaceId);
  await drizzle(database(env))
    .delete(workspaceShareDirectory)
    .where(
      and(
        eq(workspaceShareDirectory.shareId, shareId),
        eq(workspaceShareDirectory.workspaceId, workspaceId),
        eq(workspaceShareDirectory.ownerUserId, actorId),
      ),
    );
  return { revoked: true };
}

export async function readSharedMemory(
  env: Env,
  actorId: string,
  workspaceId: string,
  shareId: string,
) {
  await requireMembership(env, actorId, workspaceId);
  const [row] = await drizzle(database(env))
    .select({
      shareId: workspaceShareDirectory.shareId,
      ownerUserId: workspaceShareDirectory.ownerUserId,
      workspaceId: workspaceShareDirectory.workspaceId,
      memoryId: workspaceShareDirectory.memoryId,
      createdAt: workspaceShareDirectory.createdAt,
    })
    .from(workspaceShareDirectory)
    .where(
      and(
        eq(workspaceShareDirectory.workspaceId, workspaceId),
        eq(workspaceShareDirectory.shareId, shareId),
      ),
    )
    .limit(1);
  return row ? authorizeRow(env, actorId, row) : undefined;
}

export async function listSharedMemories(
  env: Env,
  actorId: string,
  workspaceId: string,
  input: SharedPageInput,
) {
  const access = await requireMembership(env, actorId, workspaceId);
  const limit = input.limit ?? 25;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 25 ||
    (input.q !== undefined &&
      (typeof input.q !== "string" || input.q.length > 500))
  )
    throw new WorkspaceAccessError(400, "invalid_shared_query");
  let after = 0,
    afterId = "";
  if (input.cursor) {
    try {
      if (input.cursor.length > 1024) throw new Error();
      const tuple: unknown = JSON.parse(atob(input.cursor));
      if (
        !Array.isArray(tuple) ||
        tuple.length !== 3 ||
        tuple[0] !== workspaceId ||
        !Number.isSafeInteger(tuple[1]) ||
        tuple[1] < 0 ||
        tuple[1] > 8_640_000_000_000 ||
        typeof tuple[2] !== "string" ||
        tuple[2].length > 128
      )
        throw new Error();
      [, after, afterId] = tuple;
    } catch {
      throw new WorkspaceAccessError(400, "invalid_shared_cursor");
    }
  }
  const afterDate = new Date(after * 1000);
  const rows = await drizzle(database(env))
    .select({
      shareId: workspaceShareDirectory.shareId,
      ownerUserId: workspaceShareDirectory.ownerUserId,
      workspaceId: workspaceShareDirectory.workspaceId,
      memoryId: workspaceShareDirectory.memoryId,
      createdAt: workspaceShareDirectory.createdAt,
    })
    .from(workspaceShareDirectory)
    .where(
      and(
        eq(workspaceShareDirectory.workspaceId, workspaceId),
        or(
          gt(workspaceShareDirectory.createdAt, afterDate),
          and(
            eq(workspaceShareDirectory.createdAt, afterDate),
            gt(workspaceShareDirectory.shareId, afterId),
          ),
        ),
      ),
    )
    .orderBy(
      asc(workspaceShareDirectory.createdAt),
      asc(workspaceShareDirectory.shareId),
    )
    .limit(101);
  const candidates: DirectoryRow[] = [];
  const terms = (input.q ?? "")
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  let processed = 0;
  for (const row of rows.slice(0, 100)) {
    processed++;
    const item = await authorizeRow(env, actorId, row);
    if (item && matches(item, terms)) candidates.push(row);
    if (candidates.length >= limit) break;
  }
  // Earlier page entries may have been revoked while later entries were loading.
  const fresh: SharedMemory[] = [];
  for (const row of candidates) {
    const item = await authorizeRow(env, actorId, row);
    if (item && matches(item, terms)) fresh.push(item);
  }
  const current = await requireMembership(env, actorId, workspaceId);
  if (current.memberId !== access.memberId)
    throw new WorkspaceAccessError(404, "not_found");
  const last = rows[processed - 1];
  const nextCursor =
    last && processed < rows.length
      ? btoa(
          JSON.stringify([
            workspaceId,
            Math.floor(last.createdAt.getTime() / 1000),
            last.shareId,
          ]),
        )
      : undefined;
  if (terms.length)
    fresh.sort((a, b) => lexicalScore(b, terms) - lexicalScore(a, terms));
  return { items: fresh, nextCursor, ranking: "page-local" as const };
}
function matches(item: SharedMemory, terms: string[]) {
  const text = `${item.content} ${item.tags.join(" ")}`.toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}

function lexicalScore(item: SharedMemory, terms: string[]) {
  const text = `${item.content} ${item.tags.join(" ")}`.toLocaleLowerCase();
  return terms.reduce((score, term) => score + text.split(term).length - 1, 0);
}
