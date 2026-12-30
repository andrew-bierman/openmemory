import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";
import { cleanBaseUrl } from "../../lib/urls";
import { clearStoredRecallHistory } from "../memories/recall-history";
import { sessionQueryKey } from "./query-keys";
import { useWorkspace, useWorkspaceFeedback } from "./workspace-context";

async function postAuth(apiUrl: string, path: string) {
  const response = await fetch(`${cleanBaseUrl(apiUrl)}${path}`, {
    body: "{}",
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(await response.text());
  }
}

/**
 * Cancels every in-flight workspace request, then drops all tenant-scoped
 * caches and stored recall queries and marks the session signed out, so the
 * previous identity's data is gone after sign-out or account deletion.
 */
export async function clearWorkspaceSession(
  queryClient: QueryClient,
  apiBaseUrl: string,
) {
  await queryClient.cancelQueries({ queryKey: ["openmemory"] });
  queryClient.removeQueries({
    predicate: (query) =>
      query.queryKey[0] === "openmemory" && query.queryKey[1] !== "session",
  });
  clearStoredRecallHistory();
  queryClient.setQueryData(sessionQueryKey(apiBaseUrl), null);
}

export function useSignOut() {
  const { apiBaseUrl, setToken } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const queryClient = useQueryClient();
  const { isPending, mutateAsync } = useMutation({
    mutationFn: () => postAuth(apiBaseUrl, "/api/auth/sign-out"),
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: async () => {
      setToken("");
      await clearWorkspaceSession(queryClient, apiBaseUrl);
    },
  });
  const signOut = useCallback(async () => {
    if (isPending) {
      return;
    }
    try {
      await mutateAsync();
    } catch {
      // Reported through onError.
    }
  }, [isPending, mutateAsync]);
  return { isSigningOut: isPending, signOut };
}
