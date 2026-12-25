import type { Sandbox } from "@openmemory/client";
import { useQuery } from "@tanstack/react-query";
import { LIVE_QUERY } from "../workspace/live-queries";
import { useAccountQuery } from "../workspace/queries";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";

export const EMPTY_SANDBOXES: Sandbox[] = [];

/** Sandbox registry; always read from Main. */
export function useSandboxesQuery() {
  const { canQueryTenant, mainApi, mainScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.sandboxes(mainScope),
    queryFn: ({ signal }) => mainApi.listSandboxes({ signal }),
  });
}

/** Snapshot history; always read from Main. */
export function useSnapshotsQuery() {
  const { canQueryTenant, mainApi, mainScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.snapshots(mainScope),
    queryFn: ({ signal }) => mainApi.listSnapshots({ signal }),
  });
}

/**
 * The sandbox named in the URL. `missing` is true once the registry loaded
 * without it (deleted, or a stale link).
 */
export function useActiveSandbox() {
  const { sandboxId } = useWorkspace();
  const query = useSandboxesQuery();
  const sandboxes = query.data?.sandboxes ?? EMPTY_SANDBOXES;
  const sandbox = sandboxId
    ? (sandboxes.find((item) => item.id === sandboxId) ?? null)
    : null;
  return {
    missing: Boolean(sandboxId) && query.isSuccess && !sandbox,
    sandbox,
    sandboxId,
  };
}

/** Tenant id the user types to confirm a restore, like a replace import. */
export function useMainTenantId(): string | undefined {
  const { tenantId, usesLocalTenant } = useWorkspace();
  const account = useAccountQuery().data ?? null;
  return usesLocalTenant ? tenantId : account?.workspace.tenantId;
}
