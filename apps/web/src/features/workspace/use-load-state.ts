import { useCallback } from "react";
import { type LoadState, toLoadState } from "./load-state";
import { useAwaitingData } from "./queries";
import { useWorkspace } from "./workspace-context";

type QuerySnapshot = { data: unknown; isError: boolean };

/** Load state of queries gated on `canQueryTenant`. */
export function useTenantLoadState() {
  const isAwaiting = useAwaitingData();
  return useCallback(
    (query: QuerySnapshot): LoadState => toLoadState(query, isAwaiting(query)),
    [isAwaiting],
  );
}

/** True until it is known whether anyone is signed in (SSR included). */
export function useIsSessionResolving() {
  const { hasLoadedConnection, isSessionFetched, sessionUser } = useWorkspace();
  return !hasLoadedConnection || (!sessionUser && !isSessionFetched);
}

/**
 * Load state of queries gated on a session user (account, OAuth). A local
 * tenant without a session never runs them, which `useAwaitingData` alone
 * would report as still loading.
 */
export function useSessionLoadState() {
  const { sessionUser } = useWorkspace();
  const isAwaiting = useAwaitingData();
  const canStillRun = useIsSessionResolving() || Boolean(sessionUser);
  return useCallback(
    (query: QuerySnapshot): LoadState =>
      toLoadState(query, canStillRun && isAwaiting(query)),
    [canStillRun, isAwaiting],
  );
}
