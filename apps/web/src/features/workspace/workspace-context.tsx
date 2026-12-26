import { createOpenMemoryClient } from "@openmemory/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { AuthUser } from "../../admin-components";
import { isLocalApiUrl, resolveBrowserApiUrl } from "../../connection-defaults";
import { formatError } from "../../lib/format";
import { useStoredString } from "../../lib/stored-value";
import { safeStringStorage } from "../../lib/storage";
import { buildLoginHref, cleanBaseUrl } from "../../lib/urls";
import { parseLensParam } from "../lenses/lens-search";
import { parseSandboxParam } from "../sandboxes/sandbox-search";
import {
  type OpenMemoryApi,
  type QueryScope,
  type ReadScope,
  sessionQueryKey,
} from "./query-keys";

const API_URL_STORAGE_KEY = "openmemory:apiUrl";
const TENANT_STORAGE_KEY = "openmemory:tenantId";
const LEGACY_TOKEN_STORAGE_KEY = "openmemory:token";
const DEFAULT_TENANT_ID = "local-user";

export type WorkspaceConnection = {
  /** Client for the active graph: Main, or the sandbox in the URL. */
  api: OpenMemoryApi;
  apiBaseUrl: string;
  apiUrl: string;
  canQueryTenant: boolean;
  currentRedirectPath: string;
  hasLoadedConnection: boolean;
  identityScope: string;
  isSessionFetched: boolean;
  /** Active lens id from `?lens=`, or `null` for all memories. */
  lensId: string | null;
  loginHref: string;
  /** Client that always targets Main (account, teams, sharing). */
  mainApi: OpenMemoryApi;
  /** Query scope for Main, used by snapshot and sandbox management. */
  mainScope: QueryScope;
  /** Scope of the active graph (Main or the sandbox in the URL). */
  queryScope: QueryScope;
  /** `queryScope` plus the lens, for reads that go through it. */
  readScope: ReadScope;
  requiresHostedSignIn: boolean;
  /** Active sandbox id from `?sandbox=`, or `null` for Main. */
  sandboxId: string | null;
  sessionUser: AuthUser | null;
  setApiUrl: (value: string) => void;
  setTenantId: (value: string) => void;
  setToken: (value: string) => void;
  tenantId: string;
  token: string;
  usesLocalTenant: boolean;
};

type WorkspaceFeedback = {
  error: string | null;
  reportError: (caught: unknown) => void;
  setError: (message: string | null) => void;
};

type WorkspaceUi = {
  openCapture: () => void;
};

const ConnectionContext = createContext<WorkspaceConnection | null>(null);
const FeedbackContext = createContext<WorkspaceFeedback | null>(null);
const UiContext = createContext<WorkspaceUi | null>(null);

const readApiUrl = (stored: string | null) =>
  resolveBrowserApiUrl(stored, window.location);
const readTenantId = (stored: string | null) => stored ?? DEFAULT_TENANT_ID;

function useConnectionState() {
  const [storedApiUrl, setApiUrl] = useStoredString(
    API_URL_STORAGE_KEY,
    readApiUrl,
  );
  const [storedTenantId, setTenantId] = useStoredString(
    TENANT_STORAGE_KEY,
    readTenantId,
  );
  // Bearer tokens live in memory only; never persist them or key caches by them.
  const [token, setTokenState] = useState("");
  const [tokenRevision, setTokenRevision] = useState(0);
  const setToken = useCallback((value: string) => {
    setTokenState(value);
    setTokenRevision((revision) => revision + 1);
  }, []);
  useEffect(() => {
    safeStringStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
  }, []);

  return useMemo(
    () => ({
      apiUrl: storedApiUrl ?? "",
      hasLoadedConnection: storedApiUrl !== null && storedTenantId !== null,
      setApiUrl,
      setTenantId,
      setToken,
      tenantId: storedTenantId ?? DEFAULT_TENANT_ID,
      token,
      tokenScope: token ? `bearer:${tokenRevision}` : "none",
    }),
    [
      setApiUrl,
      setTenantId,
      setToken,
      storedApiUrl,
      storedTenantId,
      token,
      tokenRevision,
    ],
  );
}

function useScopeCleanup(identityScope: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    return () => {
      // A cookie or token change may have started a new identity's request
      // under the old key: cancel it and drop the old identity's cache.
      const previousScope = {
        predicate: (query: { queryKey: readonly unknown[] }) =>
          query.queryKey[0] === "openmemory" &&
          query.queryKey.some(
            (part) =>
              typeof part === "object" &&
              part !== null &&
              "dashboardScope" in part &&
              part.dashboardScope === identityScope,
          ),
      };
      void queryClient.cancelQueries(previousScope);
      queryClient.removeQueries(previousScope);
    };
  }, [identityScope, queryClient]);
}

function WorkspaceConnectionProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const connection = useConnectionState();
  const { apiUrl, hasLoadedConnection, tenantId, token, tokenScope } =
    connection;
  const usesLocalTenant = apiUrl !== "" && isLocalApiUrl(apiUrl);
  const apiBaseUrl = cleanBaseUrl(apiUrl);
  const sandboxId =
    useSearch({
      select: (search) => parseSandboxParam(search.sandbox),
      strict: false,
    }) ?? null;
  const lensId =
    useSearch({
      select: (search) => parseLensParam(search.lens),
      strict: false,
    }) ?? null;
  const mainApi = useMemo(
    () =>
      createOpenMemoryClient(apiBaseUrl || "https://openmemory.local", {
        tenantId: usesLocalTenant ? tenantId : undefined,
        token: token || undefined,
        credentials: "include",
      }),
    [apiBaseUrl, tenantId, token, usesLocalTenant],
  );
  const api = useMemo(
    () =>
      sandboxId
        ? createOpenMemoryClient(apiBaseUrl || "https://openmemory.local", {
            tenantId: usesLocalTenant ? tenantId : undefined,
            token: token || undefined,
            credentials: "include",
            sandbox: sandboxId,
          })
        : mainApi,
    [apiBaseUrl, mainApi, sandboxId, tenantId, token, usesLocalTenant],
  );
  const sessionQuery = useQuery({
    enabled: hasLoadedConnection,
    queryKey: sessionQueryKey(apiBaseUrl),
    queryFn: ({ signal }) => mainApi.getSession({ signal }),
    // Another tab may have signed in, out, or switched accounts.
    refetchOnWindowFocus: "always",
  });
  const sessionUser = sessionQuery.data ?? null;
  const currentRedirectPath = useLocation({ select: (state) => state.href });
  const identityScope = JSON.stringify([
    apiBaseUrl,
    sessionUser?.id ?? null,
    usesLocalTenant ? tenantId : "session",
    tokenScope,
  ]);
  useScopeCleanup(identityScope);
  const mainScope = useMemo(
    () => [{ dashboardScope: identityScope, sandbox: null }] as const,
    [identityScope],
  );
  const queryScope = useMemo(
    () => [{ dashboardScope: identityScope, sandbox: sandboxId }] as const,
    [identityScope, sandboxId],
  );
  const readScope = useMemo(
    () =>
      [
        { dashboardScope: identityScope, lens: lensId, sandbox: sandboxId },
      ] as const,
    [identityScope, lensId, sandboxId],
  );

  const value = useMemo<WorkspaceConnection>(
    () => ({
      ...connection,
      api,
      apiBaseUrl,
      canQueryTenant:
        hasLoadedConnection && (usesLocalTenant || Boolean(sessionUser)),
      currentRedirectPath,
      identityScope,
      isSessionFetched: sessionQuery.isFetched,
      lensId,
      loginHref: buildLoginHref(apiBaseUrl, currentRedirectPath),
      mainApi,
      mainScope,
      queryScope,
      readScope,
      requiresHostedSignIn:
        hasLoadedConnection &&
        !usesLocalTenant &&
        sessionQuery.isFetched &&
        !sessionUser,
      sandboxId,
      sessionUser,
      usesLocalTenant,
    }),
    [
      api,
      apiBaseUrl,
      connection,
      currentRedirectPath,
      hasLoadedConnection,
      identityScope,
      lensId,
      mainApi,
      mainScope,
      queryScope,
      readScope,
      sandboxId,
      sessionQuery.isFetched,
      sessionUser,
      usesLocalTenant,
    ],
  );

  return (
    <ConnectionContext.Provider value={value}>
      {children}
    </ConnectionContext.Provider>
  );
}

/**
 * Shared workspace state for every `/_workspace` route: API URL, local tenant,
 * in-memory bearer token, the OpenMemory client, the session query, the
 * identity-scoped query keys, the page-level error banner, and UI actions.
 */
export function WorkspaceProvider({
  children,
  openCapture,
}: Readonly<{ children: ReactNode; openCapture: () => void }>) {
  const [error, setError] = useState<string | null>(null);
  const reportError = useCallback(
    (caught: unknown) => setError(formatError(caught)),
    [],
  );
  const feedback = useMemo(
    () => ({ error, reportError, setError }),
    [error, reportError],
  );
  const ui = useMemo(() => ({ openCapture }), [openCapture]);

  return (
    <WorkspaceConnectionProvider>
      <FeedbackContext.Provider value={feedback}>
        <UiContext.Provider value={ui}>{children}</UiContext.Provider>
      </FeedbackContext.Provider>
    </WorkspaceConnectionProvider>
  );
}

export function useWorkspace(): WorkspaceConnection {
  const value = useContext(ConnectionContext);
  if (!value) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider.");
  }
  return value;
}

export function useWorkspaceFeedback(): WorkspaceFeedback {
  const value = useContext(FeedbackContext);
  if (!value) {
    throw new Error(
      "useWorkspaceFeedback must be used inside WorkspaceProvider.",
    );
  }
  return value;
}

export function useWorkspaceUi(): WorkspaceUi {
  const value = useContext(UiContext);
  if (!value) {
    throw new Error("useWorkspaceUi must be used inside WorkspaceProvider.");
  }
  return value;
}
