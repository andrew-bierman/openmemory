import {
  createOpenMemoryClient,
  OpenMemoryApiError,
  type OpenMemoryPlan,
  type OperatorPlanUpdateInput,
  type OperatorTenantPage,
} from "@openmemory/client";
import {
  keepPreviousData,
  useInfiniteQuery,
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

export const OPERATOR_TENANT_PAGE_SIZE = 50;
export const OPERATOR_AUDIT_PAGE_SIZE = 25;

/** Offset-paginated tenant directory; `fetchNextPage` loads the next 50. */
export function useOperatorTenantsQuery(
  client: OperatorClient,
  scope: OperatorScope,
  filters: { enabled: boolean; plan: PlanFilter; q: string },
) {
  return useInfiniteQuery({
    enabled: filters.enabled,
    getNextPageParam: (
      lastPage: OperatorTenantPage,
      _pages: OperatorTenantPage[],
      lastOffset: number,
    ) => {
      const nextOffset = lastOffset + lastPage.tenants.length;
      return lastPage.tenants.length > 0 && nextOffset < lastPage.total
        ? nextOffset
        : undefined;
    },
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryKey: operatorKeys.tenants(scope, filters.q, filters.plan),
    queryFn: ({ pageParam, signal }) =>
      client.listOperatorTenants(
        {
          limit: OPERATOR_TENANT_PAGE_SIZE,
          offset: pageParam,
          plan: filters.plan === "all" ? undefined : filters.plan,
          q: filters.q || undefined,
        },
        { signal },
      ),
  });
}

/**
 * The audit endpoint only accepts `limit`, so "Show more" grows the limit
 * (keeping the previous rows visible while the larger page loads).
 */
export function useOperatorAuditQuery(
  client: OperatorClient,
  scope: OperatorScope,
  options: { enabled: boolean; limit: number },
) {
  return useQuery({
    enabled: options.enabled,
    placeholderData: keepPreviousData,
    queryKey: [...operatorKeys.audit(scope), options.limit] as const,
    queryFn: ({ signal }) =>
      client.listOperatorAudit({ limit: options.limit }, { signal }),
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
