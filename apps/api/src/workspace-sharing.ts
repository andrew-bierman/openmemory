import { normalizeTenantId } from "@openmemory/core";
import { and, asc, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import {
  authUser,
  workspace,
  workspaceMember,
  workspaceShareDirectory,
} from "./db/schema";
import type { Env } from "./env";
import { mapBoundedConcurrency } from "./utils";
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
const SHARE_CHECK_CONCURRENCY = 6;
const SHARE_SCAN_BATCH = 25;
const D1_MEMBER_CHUNK_SIZE = 80;
const WHITESPACE_PATTERN = /\s+/;
const shareOwnerUser = alias(authUser, "owner");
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

/**
 * Reads active membership ids for all `userIds` in a workspace using batched
 * `IN` queries instead of one D1 round-trip per user. Uses the same predicates
 * as `getWorkspaceAccess`.
 */
async function readActiveMemberIds(
  env: Env,
  workspaceId: string,
  userIds: readonly string[],
): Promise<Map<string, string | undefined>> {
  const members = new Map<string, string | undefined>();
  if (userIds.length === 0) return members;
  const orm = drizzle(database(env));
  const chunks: string[][] = [];
  for (let i = 0; i < userIds.length; i += D1_MEMBER_CHUNK_SIZE) {
    chunks.push(userIds.slice(i, i + D1_MEMBER_CHUNK_SIZE));
  }
  const chunkRows = await Promise.all(
    chunks.map((chunk) =>
      orm
        .select({
          userId: workspaceMember.userId,
          memberId: workspaceMember.id,
        })
        .from(workspace)
        .innerJoin(shareOwnerUser, eq(shareOwnerUser.id, workspace.ownerUserId))
        .innerJoin(workspaceMember, eq(workspaceMember.workspaceId, workspace.id))
        .innerJoin(authUser, eq(authUser.id, workspaceMember.userId))
        .where(
          and(
            inArray(workspaceMember.userId, chunk),
            eq(workspace.id, workspaceId),
            eq(workspaceMember.status, "active"),
            isNotNull(workspaceMember.acceptedAt),
            or(
              eq(workspaceMember.userId, workspace.ownerUserId),
              inArray(workspaceMember.role, ["admin", "member"]),
            ),
          ),
        ),
    ),
  );
  for (const rows of chunkRows) {
    for (const row of rows) {
      if (row.userId && !members.has(row.userId)) {
        members.set(row.userId, row.memberId);
      }
    }
  }
  return members;
}

/**
 * Authorizes directory rows of one workspace. Order matters: membership, then
 * grant, then membership again, then grant again, so a removal or revocation
 * that lands while the rows load still hides the content. Each step runs for
 * all rows at once, and checks all distinct members in a batched D1 query.
 */
async function authorizeRows(
  env: Env,
  actorId: string,
  workspaceId: string,
  rows: DirectoryRow[],
): Promise<Array<SharedMemory | undefined>> {
  const denied = rows.map(() => undefined);
  if (rows.length === 0) return denied;
  const userIds = [...new Set([actorId, ...rows.map((r) => r.ownerUserId)])];
  const readMembers = () => readActiveMemberIds(env, workspaceId, userIds);
  const readGrant = async (row: DirectoryRow, ownerMemberId: string) => {
    const grant = await ownerGraph(env, row.ownerUserId).readMemoryShare(
      row.shareId,
      workspaceId,
    );
    return grant &&
      grant.ownerMembershipId === ownerMemberId &&
      grant.memoryId === row.memoryId
      ? grant
      : undefined;
  };

  const members = await readMembers();
  if (!members.get(actorId)) return denied;
  const grants = await mapBoundedConcurrency(
    rows,
    SHARE_CHECK_CONCURRENCY,
    async (row) => {
      const ownerMemberId = members.get(row.ownerUserId);
      return ownerMemberId ? readGrant(row, ownerMemberId) : undefined;
    },
  );

  const currentMembers = await readMembers();
  if (currentMembers.get(actorId) !== members.get(actorId)) return denied;
  return mapBoundedConcurrency(
    rows.map((row, index) => ({ row, index })),
    SHARE_CHECK_CONCURRENCY,
    async ({ row, index }) => {
      const grant = grants[index];
      const ownerMemberId = members.get(row.ownerUserId);
      if (
        !grant ||
        !ownerMemberId ||
        currentMembers.get(row.ownerUserId) !== ownerMemberId
      )
        return undefined;
      const current = await readGrant(row, ownerMemberId);
      if (!current || current.generation !== grant.generation) return undefined;
      return {
        shareId: current.shareId,
        workspaceId: current.workspaceId,
        ownerUserId: row.ownerUserId,
        memoryId: current.memoryId,
        content: current.content,
        type: current.type,
        tags: current.tags,
      } satisfies SharedMemory;
    },
  );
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
  if (!row) return undefined;
  const [item] = await authorizeRows(env, actorId, workspaceId, [row]);
  return item;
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
    .split(WHITESPACE_PATTERN)
    .filter(Boolean);
  let processed = 0;
  const scannable = rows.slice(0, 100);
  while (processed < scannable.length && candidates.length < limit) {
    const batch = scannable.slice(processed, processed + SHARE_SCAN_BATCH);
    const items = await authorizeRows(env, actorId, workspaceId, batch);
    for (const [index, row] of batch.entries()) {
      // The cursor continues after the last row counted here.
      processed++;
      const item = items[index];
      if (item && matches(item, terms)) candidates.push(row);
      if (candidates.length >= limit) break;
    }
  }
  // Earlier page entries may have been revoked while later entries were loading.
  const fresh = (
    await authorizeRows(env, actorId, workspaceId, candidates)
  ).filter(
    (item): item is SharedMemory => item !== undefined && matches(item, terms),
  );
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
  if (terms.length > 0 && fresh.length > 1) {
    const scores = new Map<string, number>();
    for (const item of fresh) {
      scores.set(item.shareId, lexicalScore(item, terms));
    }
    fresh.sort(
      (a, b) => (scores.get(b.shareId) ?? 0) - (scores.get(a.shareId) ?? 0),
    );
  }
  return { items: fresh, nextCursor, ranking: "page-local" as const };
}
function matches(item: SharedMemory, terms: string[]) {
  if (terms.length === 0) return true;
  const text = `${item.content} ${item.tags.join(" ")}`.toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}

function lexicalScore(item: SharedMemory, terms: string[]) {
  const text = `${item.content} ${item.tags.join(" ")}`.toLocaleLowerCase();
  let score = 0;
  for (const term of terms) {
    let from = 0;
    while (true) {
      const idx = text.indexOf(term, from);
      if (idx === -1) break;
      score += 1;
      from = idx + term.length;
    }
  }
  return score;
}
