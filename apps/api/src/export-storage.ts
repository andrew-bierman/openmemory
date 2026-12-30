import type { Env } from "./env";

export type TenantExportCleanupResult = {
  r2Configured: boolean;
  prefix: string;
  attempted: number;
  deleted: number;
  failed: number;
  error?: string;
};

export function tenantExportPrefix(tenantId: string) {
  return `${tenantId}/exports/`;
}

/**
 * Snapshots live under their own prefix so a tenant purge, which clears
 * `exports/`, keeps the safety snapshot taken right before the purge.
 */
export function tenantSnapshotPrefix(tenantId: string) {
  return `${tenantId}/snapshots/`;
}

export function snapshotObjectKey(tenantId: string, snapshotId: string) {
  return `${tenantSnapshotPrefix(tenantId)}${snapshotId}.json`;
}

export function deleteTenantExports(
  env: Env,
  tenantId: string,
): Promise<TenantExportCleanupResult> {
  return deleteR2Prefix(env, tenantExportPrefix(tenantId));
}

export function deleteTenantSnapshots(
  env: Env,
  tenantId: string,
): Promise<TenantExportCleanupResult> {
  return deleteR2Prefix(env, tenantSnapshotPrefix(tenantId));
}

/**
 * True when an R2 cleanup left objects behind or could not list them. Account
 * deletion must stop on this while the account still exists: once the
 * control-plane rows are gone nobody can authenticate to retry, and the
 * remaining objects are orphaned.
 */
export function exportCleanupFailed(
  result: TenantExportCleanupResult | undefined,
) {
  return result !== undefined && result.failed > 0;
}

async function deleteR2Prefix(
  env: Env,
  prefix: string,
): Promise<TenantExportCleanupResult> {
  if (!env.MEMORY_EXPORTS) {
    return {
      r2Configured: false,
      prefix,
      attempted: 0,
      deleted: 0,
      failed: 0,
    };
  }

  const bucket = env.MEMORY_EXPORTS;
  let attempted = 0;
  let deleted = 0;
  let nextPage: ReturnType<typeof bucket.list> | undefined;

  try {
    nextPage = bucket.list({ prefix });
    while (nextPage) {
      const listed: Awaited<ReturnType<typeof bucket.list>> = await nextPage;
      nextPage = listed.truncated
        ? bucket.list({ prefix, cursor: listed.cursor })
        : undefined;
      const keys = listed.objects.map((object) => object.key);
      attempted += keys.length;

      if (keys.length > 0) {
        await bucket.delete(keys);
        deleted += keys.length;
      }
    }

    return {
      r2Configured: true,
      prefix,
      attempted,
      deleted,
      failed: attempted - deleted,
    };
  } catch (error) {
    // Prevent an unhandled rejection if the pipelined next-page list also fails.
    void nextPage?.catch(() => {});
    return {
      r2Configured: true,
      prefix,
      attempted,
      deleted,
      failed: Math.max(attempted - deleted, 1),
      error: error instanceof Error ? error.message : "unknown_r2_delete_error",
    };
  }
}
