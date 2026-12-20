import {
  createOpenMemoryClient,
  OpenMemoryApiError,
  type OpenMemoryPlan,
  type OperatorPlanUpdateInput,
} from "@openmemory/client";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useWorkspace } from "../workspace/workspace-context";
import { type OperatorScope, operatorKeys } from "./operator-keys";

export type OperatorClient = ReturnType<typeof createOpenMemoryClient>;
export type PlanFilter = OpenMemoryPlan | "all";

/**
 * Operator client. The optional break-glass secret is passed in from React
 * state only; it is never persisted or placed in a query key.
 */
export function useOperatorClient(secret: string, revision: number) {
  const { apiBaseUrl, hasLoadedConnection } = useWorkspace();
  const client = useMemo(
    () =>
      createOpenMemoryClient(apiBaseUrl || "https://openmemory.local", {
        credentials: "include",
        operatorSecret: secret || undefined,
      }),
    [apiBaseUrl, secret],
  );
  const scope = useMemo<OperatorScope>(
    () => [apiBaseUrl, revision],
    [apiBaseUrl, revision],
  );
  const ready = hasLoadedConnection && Boolean(apiBaseUrl);
  return { client, ready, scope };
}

function isAuthError(error: unknown) {
  return (
    error instanceof OpenMemoryApiError &&
    (error.status === 401 || error.status === 403)
  );
}

export function useOperatorSessionQuery(
  client: OperatorClient,
  scope: OperatorScope,
  options: { enabled: boolean; hasSecret: boolean },
) {
  const queryClient = useQueryClient();
  return useQuery({
    enabled: options.enabled,
    queryKey: operatorKeys.session(scope),
    queryFn: async ({ signal }) => {
      try {
        const session = await client.getOperatorSession({ signal });
        queryClient.setQueryData(operatorKeys.sessionProbe, session);
        return session;
      } catch (error) {
        if (isAuthError(error)) {
          queryClient.setQueryData(operatorKeys.sessionProbe, null);
          if (!options.hasSecret) {
            return null;
          }
        }
        throw error;
      }
    },
    retry: false,
  });
}

export function useOperatorTenantsQuery(
  client: OperatorClient,
  scope: OperatorScope,
  filters: { enabled: boolean; plan: PlanFilter; q: string },
) {
  return useQuery({
    enabled: filters.enabled,
    placeholderData: keepPreviousData,
    queryKey: operatorKeys.tenants(scope, filters.q, filters.plan),
    queryFn: ({ signal }) =>
      client.listOperatorTenants(
        {
          limit: 50,
          plan: filters.plan === "all" ? undefined : filters.plan,
          q: filters.q || undefined,
        },
        { signal },
      ),
  });
}

export function useOperatorAuditQuery(
  client: OperatorClient,
  scope: OperatorScope,
  enabled: boolean,
) {
  return useQuery({
    enabled,
    queryKey: operatorKeys.audit(scope),
    queryFn: ({ signal }) =>
      client.listOperatorAudit({ limit: 25 }, { signal }),
  });
}

export function useUpdateTenantPlan(client: OperatorClient) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      workspaceId,
    }: {
      input: OperatorPlanUpdateInput;
      workspaceId: string;
    }) => client.updateOperatorTenantPlan(workspaceId, input),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: operatorKeys.tenantsPrefix }),
        queryClient.invalidateQueries({ queryKey: operatorKeys.auditPrefix }),
      ]),
  });
}
