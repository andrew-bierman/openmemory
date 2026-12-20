import {
  type Account,
  type AccountDeletionResult,
  type ConversationMessageInput,
  createOpenMemoryClient,
  type GraphEdge,
  type GraphExportResult,
  type GraphImportPreviewResult,
  type GraphImportResult,
  type GraphStats,
  type IndexRepairResult,
  type Memory,
  type OAuthClientRegistration,
  type OAuthConnection,
  OpenMemoryApiError,
  type ReadinessSnapshot,
  type SourceIngestResult,
} from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  OpenMemoryLogo,
  Select,
  Textarea,
} from "@openmemory/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRoute } from "@tanstack/react-router";
import type { Updater } from "@tanstack/react-table";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle2,
  ChevronDown,
  Database,
  FileText,
  GitBranch,
  HelpCircle,
  KeyRound,
  Menu,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  RefreshCw,
  Send,
  ServerCog,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  type FormEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import {
  AccountStatus,
  AdminWorkspace,
  type AuthUser,
  buildLoginHref,
  safeGitHubIssueUrl,
} from "../admin-components";
import { isLocalApiUrl, resolveBrowserApiUrl } from "../connection-defaults";
import {
  KnowledgeMap,
  MemoryDataTable,
  type MemoryTableSorting,
} from "../dashboard-components";
import {
  type DashboardMetrics,
  getDashboardMetrics,
  getGraphImportPreviewSummary,
  getGraphOperationsSummary,
  getLifecycleDistribution,
  getMemoryNeighborDetails,
  getReadinessSummary,
  getRecentActivity,
  getSourceIngestSummary,
  getTypeDistribution,
} from "../dashboard-model";
import { MemoryPresetPill, useMemoryLabConfig } from "../memory-lab-store";
import { TeamPanel } from "../team-components";
import { Route as rootRoute } from "./__root";

const INITIAL_ACTIVITY_NOW = new Date("2026-01-07T00:00:00.000Z");

const DashboardOverview = lazy(() =>
  import("../dashboard-overview")
    .then((module) => ({
      default: module.DashboardOverview,
    }))
    .catch(() => ({
      default: () => (
        <div className="error">
          Unable to load overview charts. Try refreshing the page.
        </div>
      ),
    })),
);
const MemoryLabPanel = lazy(() =>
  import("../memory-lab")
    .then((module) => ({
      default: module.MemoryLabPanel,
    }))
    .catch(() => ({
      default: () => (
        <div className="error">
          Unable to load Memory Lab. Try refreshing the page.
        </div>
      ),
    })),
);
const OVERVIEW_SKELETON_TILES = [
  "activity",
  "graph",
  "types",
  "relationships",
  "lifecycle",
  "index",
];

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (search: Record<string, unknown>) => ({
    graphRelationship: parseRelationshipParam(search.graphRelationship),
    graphSearch: parseSearchTextParam(search.graphSearch),
    graphType: parseMemoryTypeParam(search.graphType),
    memoryId: parseMemoryId(search.memoryId),
    memorySearch: parseSearchTextParam(search.memorySearch),
    memorySort: parseMemorySortParam(search.memorySort),
    memoryType: parseMemoryTypeParam(search.memoryType),
    recallQuery: parseSearchTextParam(search.recallQuery),
    view: parseView(search.view),
  }),
  component: Home,
});

const VIEW_LABELS = {
  recall: "Memories",
  graph: "Brain",
  ingest: "Ingest",
  lab: "Memory Lab",
  mcp: "MCP Setup",
  operations: "Operations",
  admin: "Settings",
} as const;

type View = keyof typeof VIEW_LABELS;
type DashboardSearch = ReturnType<typeof Route.useSearch>;

const DEFAULT_MEMORY_SORT: MemoryTableSorting = [
  { id: "updatedAt", desc: true },
];
const MEMORY_SORT_COLUMNS = new Set([
  "content",
  "signals",
  "status",
  "type",
  "updatedAt",
]);
const DEFAULT_DASHBOARD_SEARCH = {
  graphRelationship: undefined,
  graphSearch: undefined,
  graphType: undefined,
  memoryId: undefined,
  memorySearch: undefined,
  memorySort: undefined,
  memoryType: undefined,
  recallQuery: undefined,
  view: "recall",
} satisfies DashboardSearch;

function Home() {
  const routeSearch = Route.useSearch();
  const hasMounted = useHasMounted();
  const {
    graphRelationship,
    graphSearch,
    graphType,
    memoryId,
    memorySearch,
    memorySort,
    memoryType,
    recallQuery,
    view: searchView,
  } = hasMounted ? routeSearch : DEFAULT_DASHBOARD_SEARCH;
  const view = parseView(searchView);
  const navigate = Route.useNavigate();
  const [apiUrl, setApiUrlState] = useState("");
  const [hasLoadedApiUrl, setHasLoadedApiUrl] = useState(false);
  const [tenantId, setTenantId, hasLoadedTenantId] = useLocalStorage(
    "openmemory:tenantId",
    "local-user",
  );
  const [token, setToken, hasLoadedToken] = useLocalStorage(
    "openmemory:token",
    "",
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [localConnectionOpen, setLocalConnectionOpen] = useState(false);
  const [graphImportOpen, setGraphImportOpen] = useState(false);
  const setApiUrl = useCallback((nextValue: string) => {
    setApiUrlState(nextValue);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("openmemory:apiUrl", nextValue);
    }
  }, []);
  useEffect(() => {
    const stored = window.localStorage.getItem("openmemory:apiUrl");
    const resolved = resolveBrowserApiUrl(stored, window.location);
    setApiUrlState(resolved);
    if (stored !== null && stored !== resolved) {
      window.localStorage.setItem("openmemory:apiUrl", resolved);
    }
    setHasLoadedApiUrl(true);
  }, []);
  const [content, setContent] = useState("");
  const [ingestContent, setIngestContent] = useState("");
  const [ingestMode, setIngestMode] = useState<"document" | "conversation">(
    "conversation",
  );
  const [ingestConversationId, setIngestConversationId] = useState(
    () => `conversation-${crypto.randomUUID()}`,
  );
  const memoryLab = useMemoryLabConfig();
  const [ingestSource, setIngestSource] = useState("conversation");
  const [workspaceName, setWorkspaceName] = useState("");
  const [profileName, setProfileName] = useState("");
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState("");
  const [deleteConfirmTenantId, setDeleteConfirmTenantId] = useState("");
  const [sharedReadAccess, setSharedReadAccess] = useState(false);
  const [oauthClientName, setOauthClientName] = useState(
    "OpenMemory MCP Client",
  );
  const [oauthRedirectUris, setOauthRedirectUris] = useState(
    "http://127.0.0.1:39123/callback",
  );
  const [activityNow, setActivityNow] = useState(INITIAL_ACTIVITY_NOW);
  const [tags, setTags] = useState("");
  const [type, setType] = useState("fact");
  const [recallDraft, setRecallDraft] = useState(
    recallQuery ?? "recent project context",
  );
  const [lastExport, setLastExport] = useState<GraphExportResult | null>(null);
  const [importConfirmTenantId, setImportConfirmTenantId] = useState("");
  const [importConflictPolicy, setImportConflictPolicy] = useState<
    "skip" | "overwrite" | "semantic_merge"
  >("skip");
  const [importMode, setImportMode] = useState<"replace" | "merge">("merge");
  const [importPayload, setImportPayload] = useState("");
  const [lastImportPreview, setLastImportPreview] =
    useState<GraphImportPreviewResult | null>(null);
  const [lastImportResult, setLastImportResult] =
    useState<GraphImportResult | null>(null);
  const [lastIndexRepair, setLastIndexRepair] =
    useState<IndexRepairResult | null>(null);
  const [lastSourceIngest, setLastSourceIngest] =
    useState<SourceIngestResult | null>(null);
  const [lastAccountDeletion, setLastAccountDeletion] =
    useState<AccountDeletionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const usesLocalTenant = apiUrl !== "" && isLocalApiUrl(apiUrl);
  const hasLoadedConnection =
    hasLoadedApiUrl && hasLoadedTenantId && hasLoadedToken;
  const queryClient = useQueryClient();
  const apiBaseUrl = cleanBaseUrl(apiUrl);

  const api = useMemo(
    () =>
      createOpenMemoryClient(apiBaseUrl || "https://openmemory.local", {
        tenantId: usesLocalTenant ? tenantId : undefined,
        token: token || undefined,
        credentials: "include",
      }),
    [apiBaseUrl, tenantId, token, usesLocalTenant],
  );
  const sessionQuery = useQuery({
    enabled: hasLoadedConnection,
    queryKey: ["openmemory", "session", apiBaseUrl],
    queryFn: () => getSession(apiBaseUrl),
  });
  const sessionUser = sessionQuery.data ?? null;
  const canQueryTenant =
    hasLoadedConnection && (usesLocalTenant || Boolean(sessionUser));
  const requiresHostedSignIn =
    hasLoadedConnection &&
    !usesLocalTenant &&
    sessionQuery.isFetched &&
    !sessionUser;
  const currentRedirectPath = hasMounted
    ? `${window.location.pathname}${window.location.search}`
    : "/";
  const loginHref = buildLoginHref(apiBaseUrl, currentRedirectPath);
  const identityScope = JSON.stringify([
    apiBaseUrl,
    sessionUser?.id ?? null,
    usesLocalTenant ? tenantId : "session",
    token,
  ]);
  const queryScope = useMemo(
    () => [{ dashboardScope: identityScope }] as const,
    [identityScope],
  );
  useEffect(() => {
    // Queries have different prefixes (memory ID, recall query), so identify
    // their common scope by its marker rather than a positional key index.
    return () => {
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
      // A cookie change may have started a new user's request under the old
      // key. Discard that in-flight result and the old cache on identity change.
      void queryClient.cancelQueries(previousScope);
      queryClient.removeQueries(previousScope);
    };
  }, [identityScope, queryClient]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A different signed-in identity must explicitly opt in again.
  useEffect(() => {
    setSharedReadAccess(false);
  }, [sessionUser?.id]);
  const memoriesQuery = useQuery({
    enabled: canQueryTenant,
    queryKey: ["openmemory", "memories", ...queryScope],
    queryFn: () => api.listAllMemories(),
  });
  const profileQuery = useQuery({
    enabled: canQueryTenant,
    queryKey: ["openmemory", "profile", ...queryScope],
    queryFn: () => api.getProfile(),
  });
  const graphStatsQuery = useQuery({
    enabled: canQueryTenant,
    queryKey: ["openmemory", "graph-stats", ...queryScope],
    queryFn: () => api.getGraphStats(),
  });
  const graphRelationshipsQuery = useQuery({
    enabled: canQueryTenant && view === "graph",
    queryKey: ["openmemory", "graph-relationships", ...queryScope],
    queryFn: () => api.getGraphRelationships(),
  });
  const graphEdgesQuery = useQuery({
    enabled: canQueryTenant && view === "graph",
    queryKey: ["openmemory", "graph-edges", ...queryScope],
    queryFn: () => api.listAllGraphEdges(),
  });
  const selectedMemoryQuery = useQuery({
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: ["openmemory", "memory", memoryId, ...queryScope],
    queryFn: () => api.getMemory(memoryId ?? ""),
  });
  const neighborsQuery = useQuery({
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: ["openmemory", "neighbors", memoryId, ...queryScope],
    queryFn: () => api.getNeighbors(memoryId ?? ""),
  });
  const oauthConnectionsQuery = useQuery({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: ["openmemory", "oauth-connections", ...queryScope],
    queryFn: () => api.listOAuthConnections().catch(() => []),
  });
  const oauthClientsQuery = useQuery({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: ["openmemory", "oauth-clients", ...queryScope],
    queryFn: () => api.listOAuthClients().catch(() => []),
  });
  const readinessQuery = useQuery({
    enabled: canQueryTenant,
    queryKey: ["openmemory", "readiness", ...queryScope],
    queryFn: () => api.getReadiness().catch(() => null),
  });
  const accountQuery = useQuery<Account | null>({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: ["openmemory", "account", ...queryScope],
    queryFn: () => api.getAccount(),
  });
  const contextQuery = useQuery({
    enabled: canQueryTenant && Boolean(recallQuery),
    queryKey: [
      "openmemory",
      "context",
      recallQuery,
      memoryLab.config.retrieval.resultLimit,
      memoryLab.config.evolution.showSuperseded,
      ...queryScope,
    ],
    queryFn: () =>
      api.getContext(recallQuery ?? "", {
        limit: memoryLab.config.retrieval.resultLimit,
        includeHistorical: memoryLab.config.evolution.showSuperseded,
        includeProfile: true,
      }),
  });
  const memories = memoriesQuery.data ?? [];
  const selectedMemory = selectedMemoryQuery.data ?? null;
  const neighbors = neighborsQuery.data ?? [];
  const allGraphEdges = useMemo(() => {
    const graphEdges = graphEdgesQuery.data ?? [];
    const selectedNeighbors = neighborsQuery.data ?? [];
    if (graphEdges.length === 0) {
      return selectedNeighbors;
    }
    if (selectedNeighbors.length === 0) {
      return graphEdges;
    }
    const merged: GraphEdge[] = [];
    const seen = new Set<string>();
    for (const edge of [...graphEdges, ...selectedNeighbors]) {
      const key = `${edge.sourceId}:${edge.relationship}:${edge.targetId}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(edge);
      }
    }
    return merged;
  }, [graphEdgesQuery.data, neighborsQuery.data]);
  const graphStats = graphStatsQuery.data ?? null;
  const graphRelationships = graphRelationshipsQuery.data ?? [];
  const oauthConnections = oauthConnectionsQuery.data ?? [];
  const oauthClients = oauthClientsQuery.data ?? [];
  const readiness = readinessQuery.data ?? null;
  const account = accountQuery.data ?? null;
  const context = contextQuery.data ?? null;
  const profile = profileQuery.data?.summary ?? "";

  const dashboardMetrics = useMemo(
    () => getDashboardMetrics(memories, graphStats, oauthConnections),
    [memories, graphStats, oauthConnections],
  );
  const recentActivity = useMemo(
    () => getRecentActivity(memories, activityNow),
    [activityNow, memories],
  );
  const typeDistribution = useMemo(
    () => getTypeDistribution(memories),
    [memories],
  );
  const lifecycleDistribution = useMemo(
    () => getLifecycleDistribution(memories),
    [memories],
  );
  const tableGlobalFilter = memorySearch ?? "";
  const tableTypeFilter = memoryType ?? "all";
  const tableSorting = useMemo(() => parseMemorySort(memorySort), [memorySort]);
  const graphGlobalFilter = graphSearch ?? "";
  const graphRelationshipFilter = graphRelationship ?? "all";
  const graphTypeFilter = graphType ?? "all";

  useEffect(() => {
    const nextName = account?.user.name ?? sessionUser?.name ?? "";
    if (nextName && !profileName) {
      setProfileName(nextName);
    }
  }, [account?.user.name, profileName, sessionUser?.name]);

  useEffect(() => {
    setActivityNow(new Date());
  }, []);

  useEffect(() => {
    if (memoryLab.hasLoaded) {
      setType(memoryLab.config.capture.defaultType);
    }
  }, [memoryLab.config.capture.defaultType, memoryLab.hasLoaded]);

  const invalidateDashboard = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["openmemory", "memories"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "profile"] }),
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "graph-stats"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "graph-edges"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "oauth-connections"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "oauth-clients"],
      }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "readiness"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "account"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "session"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "context"] }),
    ]);
  }, [queryClient]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(formatError(caught));
    }
  }, []);

  const refresh = useCallback(async () => {
    await run(invalidateDashboard);
  }, [invalidateDashboard, run]);
  useEffect(() => {
    setRecallDraft(recallQuery ?? "recent project context");
  }, [recallQuery]);
  const selectView = useCallback(
    (nextView: View) => {
      void navigate({
        resetScroll: nextView !== view,
        to: "/",
        search: (previous) => ({
          ...previous,
          memoryId: nextView === "graph" ? previous.memoryId : undefined,
          view: nextView,
        }),
      });
    },
    [navigate, view],
  );
  const selectMemory = useCallback(
    (nextMemoryId: string | null) => {
      void navigate({
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          memoryId: nextMemoryId ?? undefined,
          view: "graph",
        }),
      });
    },
    [navigate],
  );
  const updateMemorySearch = useCallback(
    (nextSearch: string) => {
      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          memoryId: undefined,
          memorySearch: nextSearch.trim() ? nextSearch : undefined,
          view: "recall",
        }),
      });
    },
    [navigate],
  );
  const updateMemoryType = useCallback(
    (nextType: string) => {
      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          memoryId: undefined,
          memoryType: nextType === "all" ? undefined : nextType,
          view: "recall",
        }),
      });
    },
    [navigate],
  );
  const updateMemorySorting = useCallback(
    (updater: Updater<MemoryTableSorting>) => {
      const nextSorting =
        typeof updater === "function" ? updater(tableSorting) : updater;

      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          memoryId: undefined,
          memorySort: serializeMemorySort(nextSorting),
          view: "recall",
        }),
      });
    },
    [navigate, tableSorting],
  );
  const updateGraphSearch = useCallback(
    (nextSearch: string) => {
      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          graphSearch: nextSearch.trim() ? nextSearch : undefined,
          view: "graph",
        }),
      });
    },
    [navigate],
  );
  const updateGraphType = useCallback(
    (nextType: string) => {
      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          graphType: nextType === "all" ? undefined : nextType,
          view: "graph",
        }),
      });
    },
    [navigate],
  );
  const updateGraphRelationship = useCallback(
    (nextRelationship: string) => {
      void navigate({
        replace: true,
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          graphRelationship:
            nextRelationship === "all" ? undefined : nextRelationship,
          view: "graph",
        }),
      });
    },
    [navigate],
  );
  const submitRecallQuery = useCallback(
    (nextQuery: string) => {
      const trimmedQuery = nextQuery.trim();
      void navigate({
        resetScroll: false,
        to: "/",
        search: (previous) => ({
          ...previous,
          recallQuery: trimmedQuery || undefined,
          view: "recall",
        }),
      });
    },
    [navigate],
  );

  const createMemoryMutation = useMutation({
    mutationFn: api.createMemory,
    onError: (caught) => {
      const message = formatError(caught);
      setError(message);
      toast.error(message);
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      void invalidateDashboard();
    },
  });
  const ingestSourceMutation = useMutation({
    mutationFn: async (input: {
      content: string;
      conversationId: string;
      mode: "document" | "conversation";
      source: string;
      tags: string[];
    }) =>
      input.mode === "conversation"
        ? api.ingestConversation({
            conversationId: input.conversationId,
            source: input.source || "conversation",
            tags: input.tags,
            messages: parseConversationTranscript(input.content),
          })
        : api.ingestSource({
            content: input.content,
            source: input.source || "document",
            tags: input.tags,
          }),
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => {
      setError(null);
      setLastSourceIngest(null);
    },
    onSuccess: invalidateDashboard,
  });
  const forgetMemoryMutation = useMutation({
    mutationFn: api.forgetMemory,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const authMutation = useMutation({
    mutationFn: ({
      path,
      body,
    }: {
      path: string;
      body: Record<string, unknown>;
    }) => authRequest(apiBaseUrl, path, body),
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const revokeOAuthMutation = useMutation({
    mutationFn: api.revokeOAuthConnection,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const createOAuthClientMutation = useMutation({
    mutationFn: api.createOAuthClient,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const deleteOAuthClientMutation = useMutation({
    mutationFn: api.deleteOAuthClient,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const renameWorkspaceMutation = useMutation({
    mutationFn: api.renameWorkspace,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const updateProfileMutation = useMutation({
    mutationFn: api.updateAccountProfile,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: invalidateDashboard,
  });
  const deleteAccountMutation = useMutation({
    mutationFn: api.deleteAccount,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: async (result) => {
      setLastAccountDeletion(result);
      setDeleteConfirmEmail("");
      setDeleteConfirmTenantId("");
      queryClient.setQueryData(["openmemory", "session", apiBaseUrl], null);
      queryClient.setQueryData(["openmemory", "memories", ...queryScope], []);
      queryClient.setQueryData(["openmemory", "profile", ...queryScope], {
        summary: "",
      });
      queryClient.setQueryData(
        ["openmemory", "oauth-connections", ...queryScope],
        [],
      );
      queryClient.setQueryData(
        ["openmemory", "oauth-clients", ...queryScope],
        [],
      );
      queryClient.setQueryData(["openmemory", "account", ...queryScope], null);
      queryClient.setQueryData(
        ["openmemory", "readiness", ...queryScope],
        null,
      );
      queryClient.removeQueries({ queryKey: ["openmemory", "context"] });
      await queryClient.invalidateQueries({
        queryKey: ["openmemory", "session"],
      });
    },
  });
  const exportGraphMutation = useMutation({
    mutationFn: api.exportGraph,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: (result) => setLastExport(result),
  });
  const importPreviewMutation = useMutation({
    mutationFn: api.previewGraphImport,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: (result) => setLastImportPreview(result),
  });
  const importGraphMutation = useMutation({
    mutationFn: api.importGraph,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: async (result) => {
      setLastImportResult(result);
      await invalidateDashboard();
    },
  });
  const repairIndexMutation = useMutation({
    mutationFn: api.repairIndex,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: (result) => setLastIndexRepair(result),
  });
  const isLoading =
    sessionQuery.isFetching ||
    memoriesQuery.isFetching ||
    profileQuery.isFetching ||
    graphStatsQuery.isFetching ||
    graphRelationshipsQuery.isFetching ||
    graphEdgesQuery.isFetching ||
    selectedMemoryQuery.isFetching ||
    neighborsQuery.isFetching ||
    accountQuery.isFetching ||
    oauthConnectionsQuery.isFetching ||
    oauthClientsQuery.isFetching ||
    readinessQuery.isFetching ||
    contextQuery.isFetching ||
    createMemoryMutation.isPending ||
    ingestSourceMutation.isPending ||
    forgetMemoryMutation.isPending ||
    authMutation.isPending ||
    revokeOAuthMutation.isPending ||
    createOAuthClientMutation.isPending ||
    deleteOAuthClientMutation.isPending ||
    renameWorkspaceMutation.isPending ||
    updateProfileMutation.isPending ||
    deleteAccountMutation.isPending ||
    exportGraphMutation.isPending ||
    importPreviewMutation.isPending ||
    importGraphMutation.isPending ||
    repairIndexMutation.isPending;

  async function remember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await createMemoryMutation.mutateAsync({
        content,
        type,
        tags: parseTags(tags),
      });
      setContent("");
      setTags("");
      setCaptureOpen(false);
      toast.success("Memory saved");
    } catch {
      // Handled by mutation onError.
    }
  }

  async function recall(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    submitRecallQuery(recallDraft);
  }

  async function ingest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const result = await ingestSourceMutation.mutateAsync({
        content: ingestContent,
        conversationId: ingestConversationId,
        mode: ingestMode,
        source: ingestSource,
        tags: parseTags(tags),
      });
      setIngestContent("");
      if (ingestMode === "conversation") {
        setIngestConversationId(`conversation-${crypto.randomUUID()}`);
      }
      setLastSourceIngest(result);
      toast.success("Source ingested");
    } catch {
      // Handled by mutation onError.
    }
  }

  async function inspectMemory(id: string) {
    selectMemory(id);
  }

  async function forget(id: string) {
    try {
      await forgetMemoryMutation.mutateAsync(id);
      toast.success("Memory forgotten");
    } catch {
      // Handled by mutation onError.
    }
  }

  async function signOut() {
    try {
      await authMutation.mutateAsync({
        path: "/api/auth/sign-out",
        body: {},
      });
      queryClient.setQueryData(["openmemory", "session", apiBaseUrl], null);
      queryClient.setQueryData(["openmemory", "memories", ...queryScope], []);
      queryClient.setQueryData(["openmemory", "profile", ...queryScope], {
        summary: "",
      });
      queryClient.setQueryData(
        ["openmemory", "oauth-connections", ...queryScope],
        [],
      );
      queryClient.setQueryData(
        ["openmemory", "oauth-clients", ...queryScope],
        [],
      );
      queryClient.setQueryData(["openmemory", "account", ...queryScope], null);
      queryClient.removeQueries({ queryKey: ["openmemory", "context"] });
    } catch {
      // Handled by mutation onError.
    }
  }

  async function revokeOAuthConnection(clientId: string) {
    try {
      await revokeOAuthMutation.mutateAsync(clientId);
    } catch {
      // Handled by mutation onError.
    }
  }

  async function createManagedOAuthClient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await createOAuthClientMutation.mutateAsync({
        name: oauthClientName.trim() || "OpenMemory MCP Client",
        redirectUris: parseRedirectUris(oauthRedirectUris),
        scopes: [
          "openid",
          "profile",
          "memory:read",
          "memory:write",
          ...(sharedReadAccess ? ["memory:shared:read"] : []),
        ],
      });
    } catch {
      // Handled by mutation onError.
    }
  }

  async function deleteManagedOAuthClient(clientId: string) {
    try {
      await deleteOAuthClientMutation.mutateAsync(clientId);
    } catch {
      // Handled by mutation onError.
    }
  }

  async function renameCurrentWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = workspaceName.trim() || account?.workspace.name;
    if (!nextName) {
      return;
    }

    try {
      await renameWorkspaceMutation.mutateAsync(nextName);
    } catch {
      // Handled by mutation onError.
    }
  }

  async function saveCurrentProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = profileName.trim() || account?.user.name;
    if (!nextName) {
      return;
    }

    try {
      await updateProfileMutation.mutateAsync(nextName);
    } catch {
      // Handled by mutation onError.
    }
  }

  async function deleteCurrentAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account) {
      return;
    }

    try {
      await deleteAccountMutation.mutateAsync({
        confirmEmail: deleteConfirmEmail,
        confirmTenantId: deleteConfirmTenantId,
      });
    } catch {
      // Handled by mutation onError.
    }
  }

  async function exportGraph() {
    try {
      await exportGraphMutation.mutateAsync();
    } catch {
      // Handled by mutation onError.
    }
  }

  async function previewImportGraph(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const graphExport = parseImportPayload(importPayload);
    if (!graphExport) {
      return;
    }

    try {
      await importPreviewMutation.mutateAsync({
        confirmTenantId: importConfirmTenantId.trim(),
        conflictPolicy: importConflictPolicy,
        export: graphExport,
        mode: importMode,
      });
    } catch {
      // Handled by mutation onError.
    }
  }

  async function importGraph() {
    const graphExport = parseImportPayload(importPayload);
    if (!graphExport) {
      return;
    }

    try {
      await importGraphMutation.mutateAsync({
        confirmTenantId: importConfirmTenantId.trim(),
        conflictPolicy: importConflictPolicy,
        export: graphExport,
        mode: importMode,
      });
    } catch {
      // Handled by mutation onError.
    }
  }

  async function repairIndex() {
    try {
      await repairIndexMutation.mutateAsync();
    } catch {
      // Handled by mutation onError.
    }
  }

  function parseImportPayload(value: string) {
    try {
      setError(null);
      return JSON.parse(value) as unknown;
    } catch {
      setError("Import payload must be valid JSON.");
      return null;
    }
  }

  const firstQueryError =
    contextQuery.error ??
    accountQuery.error ??
    memoriesQuery.error ??
    profileQuery.error ??
    graphStatsQuery.error;
  const queryError = firstQueryError ? formatError(firstQueryError) : null;
  const recentCaptureCount = recentActivity.reduce(
    (sum, point) => sum + point.count,
    0,
  );
  const handleSelectView = useCallback(
    (nextView: View) => {
      setMobileNavOpen(false);
      selectView(nextView);
    },
    [selectView],
  );
  const upgradeHref = safeGitHubIssueUrl(account?.limitRequestUrl);

  return (
    <div className="flex min-h-dvh w-full max-w-full bg-white text-zinc-950">
      <aside
        aria-label="Workspace sidebar"
        className={
          sidebarCollapsed
            ? "sidebar hidden shrink-0 flex-col items-center gap-3 overflow-y-auto overflow-x-hidden border-r border-zinc-200 bg-[#fafafa] px-2.5 py-3 transition-[width] duration-150 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-16"
            : "sidebar hidden shrink-0 flex-col gap-3 overflow-y-auto overflow-x-hidden border-r border-zinc-200 bg-[#fafafa] p-3 transition-[width] duration-150 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-60"
        }
      >
        <div
          className={
            sidebarCollapsed
              ? "flex w-full flex-col items-center gap-1.5"
              : "flex min-h-9 w-full min-w-0 items-center justify-between gap-2"
          }
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="brand-mark grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg shadow-xs"
              aria-label="OpenMemory logo"
            >
              <OpenMemoryLogo size={32} />
            </div>
            {sidebarCollapsed ? null : (
              <span className="truncate text-[15px] font-bold tracking-tight text-zinc-950">
                OpenMemory
              </span>
            )}
          </div>
          <Button
            aria-label={
              sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
            }
            className="h-7 w-7 shrink-0 text-zinc-500 hover:text-zinc-950"
            onClick={() => setSidebarCollapsed((previous) => !previous)}
            size="icon"
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            type="button"
            variant="ghost"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen aria-hidden="true" className="h-4 w-4" />
            ) : (
              <PanelLeftClose aria-hidden="true" className="h-4 w-4" />
            )}
          </Button>
        </div>

        <SidebarNav
          activeView={view}
          collapsed={sidebarCollapsed}
          onSelect={handleSelectView}
        />

        <div className="mt-auto flex w-full min-w-0 flex-col gap-2 border-t border-zinc-200 pt-2.5">
          {usesLocalTenant && !sidebarCollapsed && !mobileNavOpen ? (
            <LocalConnectionCollapsible
              apiUrl={apiUrl}
              onOpenChange={setLocalConnectionOpen}
              open={localConnectionOpen}
              setApiUrl={setApiUrl}
              setTenantId={setTenantId}
              setToken={setToken}
              tenantId={tenantId}
              token={token}
              usesLocalTenant={usesLocalTenant}
            />
          ) : null}

          <AccountStatus
            account={account}
            apiUrl={apiBaseUrl}
            collapsed={sidebarCollapsed}
            loginRedirect={currentRedirectPath}
            onSignOut={signOut}
            sessionUser={sessionUser}
            tenantId={tenantId}
            usesLocalTenant={usesLocalTenant}
          />
        </div>
      </aside>

      <Dialog onOpenChange={setMobileNavOpen} open={mobileNavOpen}>
        <DialogContent
          className="flex flex-col gap-3 overflow-y-auto p-3.5"
          side="left"
        >
          <DialogTitle className="sr-only">Navigation</DialogTitle>
          <DialogDescription className="sr-only">
            Switch OpenMemory workspace views and manage your account.
          </DialogDescription>
          <div className="flex min-h-9 items-center gap-2.5 pr-8">
            <div
              className="brand-mark grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg shadow-xs"
              aria-label="OpenMemory logo"
            >
              <OpenMemoryLogo size={32} />
            </div>
            <span className="truncate text-[15px] font-bold tracking-tight text-zinc-950">
              OpenMemory
            </span>
          </div>
          <SidebarNav activeView={view} onSelect={handleSelectView} />
          <div className="mt-auto flex w-full min-w-0 flex-col gap-2 border-t border-zinc-200 pt-2.5">
            {usesLocalTenant ? (
              <LocalConnectionCollapsible
                apiUrl={apiUrl}
                onOpenChange={setLocalConnectionOpen}
                open={localConnectionOpen}
                setApiUrl={setApiUrl}
                setTenantId={setTenantId}
                setToken={setToken}
                tenantId={tenantId}
                token={token}
                usesLocalTenant={usesLocalTenant}
              />
            ) : null}
            <AccountStatus
              account={account}
              apiUrl={apiBaseUrl}
              loginRedirect={currentRedirectPath}
              onSignOut={signOut}
              sessionUser={sessionUser}
              tenantId={tenantId}
              usesLocalTenant={usesLocalTenant}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={setCaptureOpen} open={captureOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remember</DialogTitle>
            <DialogDescription>
              Save a fact, preference, decision, episode, or insight to your
              memory graph.
            </DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-3.5" onSubmit={remember}>
            {error ? (
              <ErrorBanner
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
                message={error}
              />
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="content">Memory</Label>
              <Textarea
                id="content"
                onChange={(event) => setContent(event.target.value)}
                placeholder="Save a fact, preference, decision, episode, or insight."
                required
                value={content}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="type">Type</Label>
                <Select
                  id="type"
                  onChange={(event) => setType(event.target.value)}
                  value={type}
                >
                  <option value="fact">Fact</option>
                  <option value="preference">Preference</option>
                  <option value="decision">Decision</option>
                  <option value="episode">Episode</option>
                  <option value="insight">Insight</option>
                  <option value="profile">Profile</option>
                  <option value="procedure">Procedure</option>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="tags">Tags</Label>
                <Input
                  id="tags"
                  onChange={(event) => setTags(event.target.value)}
                  placeholder="work, project"
                  value={tags}
                />
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button disabled={isLoading || !content.trim()} type="submit">
                Save memory
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <div className="flex min-w-0 flex-1 flex-col bg-white">
        <header className="sticky top-0 z-30 w-full min-w-0 border-b border-zinc-200 bg-white/95 backdrop-blur">
          <div className="flex min-h-14 min-w-0 items-center justify-between gap-2 px-3 py-2 sm:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                aria-label="Open navigation"
                className="h-10 w-10 shrink-0 lg:hidden"
                onClick={() => setMobileNavOpen(true)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <Menu aria-hidden="true" className="h-5 w-5" />
              </Button>
              <h1
                className="m-0 truncate text-[15px] font-semibold tracking-tight text-zinc-950"
                data-testid="active-view-title"
              >
                {VIEW_LABELS[view]}
              </h1>
              {account?.plan ? (
                <Badge
                  className="hidden sm:inline-flex"
                  variant={account.plan === "pro" ? "default" : "secondary"}
                >
                  {account.plan === "pro" ? "Pro" : "Free"}
                </Badge>
              ) : null}
            </div>
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <MemoryPresetPill
                config={memoryLab.config}
                onOpenLab={() => handleSelectView("lab")}
                onSelectPreset={memoryLab.selectPreset}
              />
              {canQueryTenant ? (
                <Button
                  className="h-10 sm:h-8"
                  onClick={() => setCaptureOpen(true)}
                  size="sm"
                  type="button"
                >
                  <Plus aria-hidden="true" className="h-4 w-4" />
                  <span>Remember</span>
                </Button>
              ) : null}
              {requiresHostedSignIn ? (
                <a
                  className="inline-flex h-10 items-center justify-center rounded-md bg-zinc-950 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 sm:h-8"
                  href={loginHref}
                >
                  Sign in
                </a>
              ) : null}
              <Button
                aria-label="Refresh"
                className="h-10 w-10 px-0 sm:h-8 sm:w-auto sm:px-2.5"
                disabled={isLoading}
                onClick={() => void refresh()}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                <span className="sr-only sm:not-sr-only">Refresh</span>
              </Button>
            </div>
          </div>
          {account?.limits && account.usage ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-zinc-100 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-600 sm:px-6">
              <span className="tabular-nums">
                {account.plan === "pro" ? "Pro" : "Free"} tier ·{" "}
                {account.usage.dailyWrites}/{account.limits.dailyWrites} writes
                today · {account.usage.dailyRecalls}/
                {account.limits.dailyRecalls} recalls today
              </span>
              <span
                aria-label="Daily counters reset at midnight UTC"
                className="inline-flex text-zinc-500"
                title="Daily counters reset at midnight UTC"
              >
                <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
              </span>
              {upgradeHref ? (
                <a
                  className="underline underline-offset-4 hover:text-zinc-950"
                  href={upgradeHref}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Request a higher limit on GitHub
                </a>
              ) : null}
            </div>
          ) : null}
        </header>

        <main className="mx-auto flex w-full max-w-[1440px] min-w-0 flex-col gap-4 px-3 pt-4 pb-8 sm:px-6 sm:pt-5">
          {requiresHostedSignIn ? (
            <Card
              className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4"
              data-testid="hosted-signin-banner"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold tracking-tight text-zinc-950">
                    Sign in to OpenMemory
                  </h2>
                  <Badge variant="secondary">Email code</Badge>
                </div>
                <p className="text-xs text-zinc-600">
                  Free tier · 250 memories · 50 writes/day · MCP OAuth
                </p>
              </div>
              <a
                className="inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-zinc-950 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
                href={loginHref}
              >
                Sign in with email
              </a>
            </Card>
          ) : null}

          {error || queryError ? (
            <ErrorBanner message={error ?? queryError ?? ""} />
          ) : null}

          {view === "recall" ? (
            <div className="flex min-w-0 flex-col gap-4">
              <section
                aria-label="Memory metrics"
                className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
              >
                <KpiCard
                  detail={`${dashboardMetrics.totalMemories} total`}
                  featured
                  icon={<Activity aria-hidden="true" className="h-4 w-4" />}
                  label="Active memories"
                  value={dashboardMetrics.activeMemories}
                />
                <KpiCard
                  detail={`${dashboardMetrics.relationshipCount} types`}
                  icon={<GitBranch aria-hidden="true" className="h-4 w-4" />}
                  label="Edges"
                  value={dashboardMetrics.totalEdges}
                />
                <KpiCard
                  detail={`${dashboardMetrics.tagCount} tags`}
                  icon={<Brain aria-hidden="true" className="h-4 w-4" />}
                  label="Entities"
                  value={dashboardMetrics.entityCount}
                />
                <KpiCard
                  detail={`${dashboardMetrics.recalledMemories} recalled`}
                  icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
                  label="MCP clients"
                  value={dashboardMetrics.oauthConnections}
                />
              </section>

              <Collapsible
                className="min-w-0 overflow-hidden rounded-xl border border-zinc-200/90 bg-white shadow-xs"
                onOpenChange={setAnalyticsOpen}
                open={analyticsOpen}
              >
                <CollapsibleTrigger asChild>
                  <button
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
                    type="button"
                  >
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <BarChart3
                        aria-hidden="true"
                        className="h-4 w-4 text-zinc-500"
                      />
                      <span>Analytics &amp; graph health</span>
                      <span className="text-xs font-normal text-zinc-500 tabular-nums">
                        {recentCaptureCount} captures (7d)
                      </span>
                    </span>
                    <ChevronDown
                      aria-hidden="true"
                      className={
                        analyticsOpen
                          ? "h-4 w-4 shrink-0 rotate-180 text-zinc-500 transition-transform"
                          : "h-4 w-4 shrink-0 text-zinc-500 transition-transform"
                      }
                    />
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="min-w-0 border-t border-zinc-200 bg-zinc-50/70 p-3.5">
                  <Suspense fallback={<DashboardOverviewSkeleton />}>
                    <DashboardOverview
                      lifecycleDistribution={lifecycleDistribution}
                      memories={memories}
                      metrics={dashboardMetrics}
                      readiness={readiness}
                      recentActivity={recentActivity}
                      typeDistribution={typeDistribution}
                    />
                  </Suspense>
                </CollapsibleContent>
              </Collapsible>

              <form
                className="toolbar grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]"
                onSubmit={recall}
              >
                <Input
                  aria-label="Recall query"
                  onChange={(event) => setRecallDraft(event.target.value)}
                  placeholder="Ask for context"
                  value={recallDraft}
                />
                <Button
                  disabled={isLoading || !recallDraft.trim()}
                  type="submit"
                >
                  <Send aria-hidden="true" />
                  Recall
                </Button>
              </form>

              <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
                <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
                  <div className="mb-3.5 flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                      Memories
                    </h2>
                  </div>
                  {memories.length === 0 ? (
                    <OnboardingEmptyState
                      canCapture={canQueryTenant}
                      hasSession={Boolean(sessionUser)}
                      loginHref={requiresHostedSignIn ? loginHref : undefined}
                      onGoToAdmin={() => handleSelectView("admin")}
                      onGoToIngest={() => handleSelectView("ingest")}
                      onOpenCapture={() => setCaptureOpen(true)}
                    />
                  ) : (
                    <MemoryDataTable
                      globalFilter={tableGlobalFilter}
                      memories={memories}
                      onForget={forget}
                      onGlobalFilterChange={updateMemorySearch}
                      onInspect={inspectMemory}
                      onSortingChange={updateMemorySorting}
                      onTypeFilterChange={updateMemoryType}
                      sorting={tableSorting}
                      typeFilter={tableTypeFilter}
                    />
                  )}
                </Card>

                <div className="flex min-w-0 flex-col gap-4">
                  <Card className="min-w-0 overflow-hidden p-4">
                    <h2 className="mb-2.5 text-sm font-semibold tracking-tight text-zinc-950">
                      Context
                    </h2>
                    <pre className="context">
                      {contextQuery.isFetching
                        ? "Assembling graph context..."
                        : context?.context ||
                          "Run recall to assemble graph context."}
                    </pre>
                  </Card>
                  <Card className="min-w-0 overflow-hidden p-4">
                    <h2 className="mb-2.5 text-sm font-semibold tracking-tight text-zinc-950">
                      Profile
                    </h2>
                    <pre className="context">
                      {profile || "No profile yet."}
                    </pre>
                  </Card>
                </div>
              </div>
            </div>
          ) : view === "ingest" ? (
            <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
              <form className="flex flex-col gap-3.5" onSubmit={ingest}>
                <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                  Ingest Source
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="ingestMode">Mode</Label>
                    <Select
                      id="ingestMode"
                      onChange={(event) =>
                        setIngestMode(
                          event.target.value === "document"
                            ? "document"
                            : "conversation",
                        )
                      }
                      value={ingestMode}
                    >
                      <option value="conversation">Conversation</option>
                      <option value="document">Document</option>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="ingestSource">Source</Label>
                    <Input
                      id="ingestSource"
                      onChange={(event) => setIngestSource(event.target.value)}
                      value={ingestSource}
                    />
                  </div>
                  {ingestMode === "conversation" ? (
                    <div className="grid gap-1.5 sm:col-span-2">
                      <Label htmlFor="ingestConversationId">
                        Conversation id
                      </Label>
                      <Input
                        id="ingestConversationId"
                        onChange={(event) =>
                          setIngestConversationId(event.target.value)
                        }
                        required
                        value={ingestConversationId}
                      />
                    </div>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ingestContent">Content</Label>
                  <Textarea
                    id="ingestContent"
                    onChange={(event) => setIngestContent(event.target.value)}
                    placeholder={
                      ingestMode === "conversation"
                        ? "user: What should OpenMemory remember?\nassistant: It should link facts, decisions, and source chunks across AI chats."
                        : undefined
                    }
                    required
                    value={ingestContent}
                  />
                </div>
                <div>
                  <Button
                    disabled={
                      isLoading ||
                      !ingestContent.trim() ||
                      (ingestMode === "conversation" &&
                        !ingestConversationId.trim())
                    }
                    type="submit"
                  >
                    Ingest
                  </Button>
                </div>
              </form>
              <SourceIngestSummaryPanel
                onInspect={inspectMemory}
                result={lastSourceIngest}
              />
            </Card>
          ) : view === "graph" ? (
            <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                Knowledge Map
              </h2>
              <GraphStatsPanel stats={graphStats} />
              <GraphOperationsPanel metrics={dashboardMetrics} />
              <KnowledgeMap
                graphRelationship={graphRelationshipFilter}
                graphSearch={graphGlobalFilter}
                graphType={graphTypeFilter}
                memories={memories}
                memoryLabConfig={memoryLab.config}
                neighbors={allGraphEdges}
                onGraphRelationshipChange={updateGraphRelationship}
                onGraphSearchChange={updateGraphSearch}
                onGraphTypeChange={updateGraphType}
                onInspect={inspectMemory}
                onUpdateMemoryLabConfig={memoryLab.updateConfig}
                relationshipCatalog={graphRelationships}
                selectedMemoryId={selectedMemory?.id ?? null}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={isLoading}
                  onClick={() => void exportGraph()}
                  type="button"
                  variant="outline"
                >
                  Export
                </Button>
                <Button
                  disabled={isLoading}
                  onClick={() => void repairIndex()}
                  type="button"
                  variant="outline"
                >
                  Repair index
                </Button>
                {lastExport ? (
                  <span className="text-xs text-zinc-500">
                    {lastExport.memoryCount} memories exported
                  </span>
                ) : null}
                {lastIndexRepair ? (
                  <span className="text-xs text-zinc-500">
                    {lastIndexRepair.attempted} memories queued ·{" "}
                    {lastIndexRepair.staleVectors.attempted} stale checked
                  </span>
                ) : null}
              </div>
              <Collapsible
                className="min-w-0 overflow-hidden rounded-lg border border-zinc-200 bg-white"
                onOpenChange={setGraphImportOpen}
                open={graphImportOpen}
              >
                <CollapsibleTrigger asChild>
                  <button
                    className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
                    type="button"
                  >
                    <span>Import / restore graph</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={
                        graphImportOpen
                          ? "h-4 w-4 shrink-0 rotate-180 text-zinc-600 transition-transform"
                          : "h-4 w-4 shrink-0 text-zinc-600 transition-transform"
                      }
                    />
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="border-t border-zinc-200 p-3.5">
                  <GraphImportPanel
                    conflictPolicy={importConflictPolicy}
                    confirmTenantId={importConfirmTenantId}
                    importMode={importMode}
                    isImporting={importGraphMutation.isPending}
                    isLoading={isLoading}
                    isPreviewing={importPreviewMutation.isPending}
                    lastImportResult={lastImportResult}
                    lastPreview={lastImportPreview}
                    onConflictPolicyChange={(nextPolicy) => {
                      setImportConflictPolicy(nextPolicy);
                      setLastImportPreview(null);
                      setLastImportResult(null);
                    }}
                    onConfirmTenantIdChange={(nextTenantId) => {
                      setImportConfirmTenantId(nextTenantId);
                      setLastImportPreview(null);
                      setLastImportResult(null);
                    }}
                    onImport={() => void importGraph()}
                    onModeChange={(nextMode) => {
                      setImportMode(nextMode);
                      setLastImportPreview(null);
                      setLastImportResult(null);
                    }}
                    onPayloadChange={(nextPayload) => {
                      setImportPayload(nextPayload);
                      setLastImportPreview(null);
                      setLastImportResult(null);
                    }}
                    onPreview={previewImportGraph}
                    payload={importPayload}
                  />
                </CollapsibleContent>
              </Collapsible>
              <MemoryDetail
                memory={selectedMemory}
                memories={memories}
                neighbors={neighbors}
                onForget={forget}
                onInspect={inspectMemory}
              />
            </Card>
          ) : view === "lab" ? (
            <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
              <Suspense
                fallback={
                  <div className="brain-loading">
                    <p className="muted">Loading Memory Lab...</p>
                  </div>
                }
              >
                <MemoryLabPanel
                  config={memoryLab.config}
                  onImportJson={memoryLab.importJson}
                  onReset={memoryLab.resetConfig}
                  onSelectPreset={memoryLab.selectPreset}
                  onUpdateConfig={memoryLab.updateConfig}
                />
              </Suspense>
            </Card>
          ) : view === "mcp" ? (
            <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
              <McpSetup
                apiUrl={apiUrl}
                canManageClients={Boolean(sessionUser)}
                sharedReadAccess={sharedReadAccess}
                onSharedReadAccessChange={setSharedReadAccess}
                clientName={oauthClientName}
                clients={oauthClients}
                connections={oauthConnections}
                isCreatingClient={createOAuthClientMutation.isPending}
                isDeletingClient={deleteOAuthClientMutation.isPending}
                onClientNameChange={setOauthClientName}
                onCreateClient={createManagedOAuthClient}
                onDeleteClient={deleteManagedOAuthClient}
                onRevoke={revokeOAuthConnection}
                onRedirectUrisChange={setOauthRedirectUris}
                redirectUris={oauthRedirectUris}
              />
            </Card>
          ) : view === "operations" ? (
            <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
              <OperationsReadiness
                apiUrl={apiUrl}
                graphStats={graphStats}
                isLoading={isLoading}
                onRefresh={refresh}
                readiness={readiness}
              />
            </Card>
          ) : (
            <AdminWorkspace
              teamPanel={
                account && sessionUser ? (
                  <TeamPanel
                    key={`${apiBaseUrl}:${sessionUser.id}`}
                    api={api}
                    userId={sessionUser.id}
                    memories={memories}
                  />
                ) : null
              }
              account={account}
              apiUrl={apiUrl}
              connections={oauthConnections}
              deleteConfirmEmail={deleteConfirmEmail}
              deleteConfirmTenantId={deleteConfirmTenantId}
              isLoading={isLoading}
              lastAccountDeletion={lastAccountDeletion}
              loginRedirect={currentRedirectPath}
              onDeleteAccount={deleteCurrentAccount}
              onRevoke={revokeOAuthConnection}
              onSaveProfile={saveCurrentProfile}
              onRenameWorkspace={renameCurrentWorkspace}
              onSignOut={signOut}
              profileName={profileName || account?.user.name || ""}
              sessionUser={sessionUser}
              setApiUrl={setApiUrl}
              setDeleteConfirmEmail={setDeleteConfirmEmail}
              setDeleteConfirmTenantId={setDeleteConfirmTenantId}
              setProfileName={setProfileName}
              setTenantId={setTenantId}
              setToken={setToken}
              setWorkspaceName={setWorkspaceName}
              tenantId={tenantId}
              token={token}
              usesLocalTenant={usesLocalTenant}
              workspaceName={
                workspaceName ||
                account?.workspace.name ||
                (usesLocalTenant ? "Local workspace" : "")
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}

function KpiCard({
  detail,
  featured = false,
  icon,
  label,
  value,
}: Readonly<{
  detail: string;
  featured?: boolean;
  icon: ReactNode;
  label: string;
  value: number;
}>) {
  return (
    <Card
      className={
        featured
          ? "min-w-0 border-blue-200/80 bg-slate-50/70 p-4"
          : "min-w-0 p-4"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-600">{label}</span>
        <span className={featured ? "text-blue-600" : "text-zinc-500"}>
          {icon}
        </span>
      </div>
      <div className="mt-2 text-2xl font-bold tracking-tight text-zinc-950 tabular-nums">
        {value}
      </div>
      <p className="mt-1 text-xs text-zinc-600 tabular-nums">{detail}</p>
    </Card>
  );
}

function LocalConnectionCollapsible({
  apiUrl,
  onOpenChange,
  open,
  setApiUrl,
  setTenantId,
  setToken,
  tenantId,
  token,
  usesLocalTenant,
}: Readonly<{
  apiUrl: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  setApiUrl: (value: string) => void;
  setTenantId: (value: string) => void;
  setToken: (value: string) => void;
  tenantId: string;
  token: string;
  usesLocalTenant: boolean;
}>) {
  return (
    <Collapsible
      className="overflow-hidden rounded-lg border border-zinc-200 bg-white"
      onOpenChange={onOpenChange}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className="flex h-8 w-full items-center justify-between gap-2 px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
          type="button"
        >
          <span>Local connection</span>
          <ChevronDown
            aria-hidden="true"
            className={
              open
                ? "h-3.5 w-3.5 rotate-180 text-zinc-500 transition-transform"
                : "h-3.5 w-3.5 text-zinc-500 transition-transform"
            }
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 border-t border-zinc-200 p-2.5">
        <div className="grid gap-1">
          <Label htmlFor="apiUrl">API URL</Label>
          <Input
            id="apiUrl"
            onChange={(event) => setApiUrl(event.target.value)}
            value={apiUrl}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="tenant">Tenant</Label>
          <Input
            disabled={!usesLocalTenant}
            id="tenant"
            onChange={(event) => setTenantId(event.target.value)}
            value={tenantId}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="token">Bearer token</Label>
          <Input
            id="token"
            onChange={(event) => setToken(event.target.value)}
            placeholder="Optional"
            type="password"
            value={token}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function OnboardingEmptyState({
  canCapture,
  hasSession,
  loginHref,
  onGoToAdmin,
  onGoToIngest,
  onOpenCapture,
}: Readonly<{
  canCapture: boolean;
  hasSession: boolean;
  loginHref?: string;
  onGoToAdmin: () => void;
  onGoToIngest: () => void;
  onOpenCapture: () => void;
}>) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
      <h3 className="text-base font-semibold text-zinc-950">
        Start your memory graph
      </h3>
      <p className="max-w-sm text-sm text-zinc-600">
        Add a memory, ingest a transcript, or connect an MCP client.
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        {loginHref ? (
          <a
            className="inline-flex h-9 items-center justify-center rounded-md bg-zinc-950 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
            href={loginHref}
          >
            Sign in with email
          </a>
        ) : (
          <>
            {canCapture ? (
              <Button onClick={onOpenCapture} type="button">
                <Plus aria-hidden="true" className="h-4 w-4" />
                Add memory
              </Button>
            ) : null}
            <Button onClick={onGoToIngest} type="button" variant="outline">
              Open ingest
            </Button>
            <Button onClick={onGoToAdmin} type="button" variant="outline">
              {hasSession ? "Settings" : "Sign in"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function OperationsReadiness({
  apiUrl,
  graphStats,
  isLoading,
  onRefresh,
  readiness,
}: Readonly<{
  apiUrl: string;
  graphStats: GraphStats | null;
  isLoading: boolean;
  onRefresh: () => Promise<void>;
  readiness: ReadinessSnapshot | null;
}>) {
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const summary = getReadinessSummary(readiness);
  const semanticIndex = readiness?.semanticIndex ?? null;
  const rerank = readiness?.rerank ?? null;
  const bindingRows = readiness
    ? Object.entries(readiness.bindings).map(([key, configured]) => ({
        configured,
        key,
        label: formatBindingLabel(key),
      }))
    : [];
  const warningRows = readiness?.warnings ?? [];

  return (
    <section className="operations-stack" aria-label="Operations readiness">
      <div className="panel-title">
        <h2>Operations</h2>
        <Button
          disabled={isLoading}
          onClick={() => void onRefresh()}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <div className="readiness-grid">
        <ReadinessCard
          icon={<ServerCog aria-hidden="true" />}
          label="Bindings"
          status={`${summary.configuredBindings}/${summary.totalBindings}`}
          tone={
            summary.configuredBindings === summary.totalBindings
              ? "good"
              : "warn"
          }
          value="Cloudflare services"
        />
        <ReadinessCard
          icon={<GitBranch aria-hidden="true" />}
          label="Graph"
          status={summary.graphStatus}
          tone={summary.graphStatus === "Typed graph" ? "good" : "warn"}
          value={`${readiness?.graph.totalEdges ?? graphStats?.totalEdges ?? 0} edges`}
        />
        <ReadinessCard
          icon={<Plug aria-hidden="true" />}
          label="MCP"
          status={summary.mcpStatus}
          tone={summary.mcpStatus === "Discoverable" ? "good" : "warn"}
          value={`${readiness?.mcp.tools.length ?? 0} tools`}
        />
        <ReadinessCard
          icon={<Database aria-hidden="true" />}
          label="Semantic index"
          status={formatSemanticIndexStatus(semanticIndex?.status)}
          tone={
            semanticIndex?.status === "current" ||
            semanticIndex?.status === undefined
              ? "good"
              : "warn"
          }
          value={`${semanticIndex?.expectedVectors ?? 0} current · ${semanticIndex?.staleVectorCandidates ?? 0} stale`}
        />
        <ReadinessCard
          icon={<Sparkles aria-hidden="true" />}
          label="Rerank"
          status={summary.rerankStatus}
          tone={summary.rerankStatus === "Needs AI" ? "warn" : "good"}
          value={formatRerankCardValue(rerank)}
        />
        <ReadinessCard
          icon={
            summary.warningCount === 0 ? (
              <CheckCircle2 aria-hidden="true" />
            ) : (
              <AlertTriangle aria-hidden="true" />
            )
          }
          label="Warnings"
          status={String(summary.warningCount)}
          tone={summary.warningCount === 0 ? "good" : "warn"}
          value={summary.productionReady ? "Ready signal" : "Needs review"}
        />
      </div>

      <div className="operations-grid">
        <section className="operations-card">
          <div className="panel-heading">
            <span>Tenant and auth</span>
            <Badge variant="outline">
              {readiness?.tenant.source ?? "loading"}
            </Badge>
          </div>
          <dl className="definition-list">
            <div>
              <dt>Tenant</dt>
              <dd>{readiness?.tenant.id ?? "Loading"}</dd>
            </div>
            <div>
              <dt>Mode</dt>
              <dd>{readiness?.auth.mode ?? "Unknown"}</dd>
            </div>
            <div>
              <dt>Better Auth URL</dt>
              <dd>
                {readiness?.auth.betterAuthUrl ??
                  (cleanBaseUrl(apiUrl) || "Same-origin")}
              </dd>
            </div>
            <div>
              <dt>Providers</dt>
              <dd>
                GitHub{" "}
                {formatProviderStatus(readiness?.auth.socialProviders.github)} ·
                Google{" "}
                {formatProviderStatus(readiness?.auth.socialProviders.google)}
              </dd>
            </div>
          </dl>
        </section>

        <section className="operations-card">
          <div className="panel-heading">
            <span>MCP discovery</span>
            <Badge>{summary.mcpStatus}</Badge>
          </div>
          <dl className="definition-list">
            <div>
              <dt>Endpoint</dt>
              <dd>
                {readiness?.mcp.endpoint ??
                  (cleanBaseUrl(apiUrl)
                    ? `${cleanBaseUrl(apiUrl)}/mcp`
                    : "/mcp")}
              </dd>
            </div>
            <div>
              <dt>Authorization</dt>
              <dd>{readiness?.mcp.authorizationServer ?? "Loading"}</dd>
            </div>
            <div>
              <dt>Protected resource</dt>
              <dd>{readiness?.mcp.protectedResource ?? "Loading"}</dd>
            </div>
            <div>
              <dt>Tools</dt>
              <dd>{readiness?.mcp.tools.join(", ") ?? "Loading"}</dd>
            </div>
          </dl>
        </section>
      </div>

      <Collapsible
        className="min-w-0 overflow-hidden rounded-lg border border-zinc-200 bg-white"
        onOpenChange={setDiagnosticsOpen}
        open={diagnosticsOpen}
      >
        <CollapsibleTrigger asChild>
          <button
            className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
            type="button"
          >
            <span>Index &amp; rerank diagnostics</span>
            <ChevronDown
              aria-hidden="true"
              className={
                diagnosticsOpen
                  ? "h-4 w-4 shrink-0 rotate-180 text-zinc-600 transition-transform"
                  : "h-4 w-4 shrink-0 text-zinc-600 transition-transform"
              }
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid min-w-0 grid-cols-1 gap-3 border-t border-zinc-200 p-3.5 lg:grid-cols-2">
          <section className="operations-card">
            <div className="panel-heading">
              <span>Semantic index</span>
              <Badge
                className={
                  semanticIndex?.repairRecommended
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : undefined
                }
                variant="outline"
              >
                {formatSemanticIndexStatus(semanticIndex?.status)}
              </Badge>
            </div>
            <dl className="definition-list">
              <div>
                <dt>Expected vectors</dt>
                <dd>{semanticIndex?.expectedVectors ?? 0}</dd>
              </div>
              <div>
                <dt>Stale candidates</dt>
                <dd>{semanticIndex?.staleVectorCandidates ?? 0}</dd>
              </div>
              <div>
                <dt>Checked sample</dt>
                <dd>{semanticIndex?.checkedVectorSample ?? 0}</dd>
              </div>
              <div>
                <dt>Missing sample</dt>
                <dd>
                  {semanticIndex?.missingVectorSample.join(", ") || "None"}
                </dd>
              </div>
              <div>
                <dt>Stale sample</dt>
                <dd>{semanticIndex?.staleVectorSample.join(", ") || "None"}</dd>
              </div>
            </dl>
          </section>

          <section className="operations-card">
            <div className="panel-heading">
              <span>Recall rerank</span>
              <Badge
                className={
                  rerank?.status === "misconfigured"
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : undefined
                }
                variant="outline"
              >
                {summary.rerankStatus}
              </Badge>
            </div>
            <dl className="definition-list">
              <div>
                <dt>Status</dt>
                <dd>{rerank?.status ?? "loading"}</dd>
              </div>
              <div>
                <dt>Model</dt>
                <dd>{rerank?.model ?? "Not configured"}</dd>
              </div>
              <div>
                <dt>Workers AI</dt>
                <dd>
                  {rerank?.workersAiConfigured ? "configured" : "missing"}
                </dd>
              </div>
              <div>
                <dt>Timeout budget</dt>
                <dd>{rerank ? `${rerank.timeoutMs}ms` : "Loading"}</dd>
              </div>
            </dl>
          </section>
        </CollapsibleContent>
      </Collapsible>

      <section className="operations-card">
        <div className="panel-heading">
          <span>Cloudflare bindings</span>
          <strong>{summary.configuredBindings} configured</strong>
        </div>
        <div className="binding-grid">
          {bindingRows.map((binding) => (
            <div
              className={
                binding.configured ? "binding-pill configured" : "binding-pill"
              }
              key={binding.key}
            >
              {binding.configured ? (
                <CheckCircle2 aria-hidden="true" />
              ) : (
                <AlertTriangle aria-hidden="true" />
              )}
              <span>{binding.label}</span>
            </div>
          ))}
          {bindingRows.length === 0 ? (
            <div className="empty-state compact">
              <h3>Readiness loading</h3>
              <p>Refresh once the API connection is available.</p>
            </div>
          ) : null}
        </div>
      </section>

      <section className="operations-card">
        <div className="panel-heading">
          <span>Warnings</span>
          <strong>{warningRows.length}</strong>
        </div>
        {warningRows.length === 0 ? (
          <div className="status-strip success">
            <CheckCircle2 aria-hidden="true" />
            <span>
              <strong>No readiness warnings</strong>
              <small>
                Current tenant and configured bindings look consistent.
              </small>
            </span>
          </div>
        ) : (
          <ul className="warning-list">
            {warningRows.map((warning) => (
              <li key={warning}>
                <AlertTriangle aria-hidden="true" />
                <span>{formatWarningLabel(warning)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function ReadinessCard({
  icon,
  label,
  status,
  tone,
  value,
}: Readonly<{
  icon: ReactNode;
  label: string;
  status: string;
  tone: "good" | "warn";
  value: string;
}>) {
  return (
    <div className={`readiness-card ${tone}`}>
      {icon}
      <span>{label}</span>
      <strong>{status}</strong>
      <small>{value}</small>
    </div>
  );
}

function SidebarNav({
  activeView,
  collapsed = false,
  onSelect,
}: Readonly<{
  activeView: View;
  collapsed?: boolean;
  onSelect: (view: View) => void;
}>) {
  const groups: Array<{
    label: string;
    items: Array<{
      view: View;
      label: string;
      icon: ReactNode;
    }>;
  }> = [
    {
      label: "Memory",
      items: [
        {
          view: "recall",
          label: "Memories",
          icon: <Database aria-hidden="true" />,
        },
        {
          view: "graph",
          label: "Brain",
          icon: <Network aria-hidden="true" />,
        },
        {
          view: "ingest",
          label: "Ingest",
          icon: <FileText aria-hidden="true" />,
        },
        {
          view: "lab",
          label: "Memory Lab",
          icon: <SlidersHorizontal aria-hidden="true" />,
        },
      ],
    },
    {
      label: "Connect & Ops",
      items: [
        {
          view: "mcp",
          label: "MCP Setup",
          icon: <Plug aria-hidden="true" />,
        },
        {
          view: "operations",
          label: "Operations",
          icon: <ServerCog aria-hidden="true" />,
        },
        {
          view: "admin",
          label: "Settings",
          icon: <Settings aria-hidden="true" />,
        },
      ],
    },
  ];

  return (
    <nav
      aria-label="Main navigation"
      className="flex w-full min-w-0 flex-col gap-3.5"
    >
      {groups.map((group) => (
        <div className="flex min-w-0 flex-col gap-0.5" key={group.label}>
          {collapsed ? null : (
            <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-600">
              {group.label}
            </div>
          )}
          {group.items.map((item) => {
            const isActive = activeView === item.view;
            return (
              <button
                aria-current={isActive ? "page" : undefined}
                aria-label={collapsed ? item.label : undefined}
                className={
                  collapsed
                    ? isActive
                      ? "mx-auto flex h-9 w-10 items-center justify-center rounded-md border border-zinc-200 bg-white text-blue-600 shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
                      : "mx-auto flex h-9 w-10 items-center justify-center rounded-md border border-transparent text-zinc-500 transition-colors hover:bg-zinc-200/60 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
                    : isActive
                      ? "flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md border border-zinc-200 bg-white px-2.5 text-left text-[13.5px] font-semibold text-zinc-950 shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:text-blue-600"
                      : "flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md border border-transparent px-2.5 text-left text-[13.5px] font-medium text-zinc-600 transition-colors hover:bg-zinc-200/60 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:text-zinc-500"
                }
                key={item.view}
                onClick={() => onSelect(item.view)}
                title={item.label}
                type="button"
              >
                {item.icon}
                {collapsed ? null : (
                  <span className="min-w-0 truncate">{item.label}</span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function DashboardOverviewSkeleton() {
  return (
    <section
      aria-label="Memory overview loading"
      className="grid min-h-56 min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
    >
      {OVERVIEW_SKELETON_TILES.map((tile) => (
        <div
          aria-hidden="true"
          className="flex min-h-24 flex-col justify-between gap-2 rounded-lg border border-zinc-200 bg-white p-4"
          key={tile}
        >
          <span className="h-2.5 w-1/2 animate-pulse rounded-full bg-zinc-200" />
          <strong className="h-6 w-2/3 animate-pulse rounded-full bg-zinc-200" />
          <small className="h-2.5 w-full animate-pulse rounded-full bg-zinc-200" />
        </div>
      ))}
    </section>
  );
}

function SourceIngestSummaryPanel({
  onInspect,
  result,
}: Readonly<{
  onInspect: (id: string) => Promise<void>;
  result: SourceIngestResult | null;
}>) {
  if (!result) {
    return (
      <section
        className="source-result-panel empty"
        aria-label="Source ingest summary"
      >
        <span>No ingest yet</span>
        <p>Submit a conversation or document to create memories and edges.</p>
      </section>
    );
  }

  const summary = getSourceIngestSummary(result);
  const firstMemoryId = result.memories[0]?.id ?? null;

  return (
    <section className="source-result-panel" aria-label="Source ingest summary">
      <div className="panel-heading">
        <span>Ingestion indexed</span>
        <strong>{summary.sourceId}</strong>
      </div>
      <ul className="source-result-grid">
        <li>
          <span>Chunks</span>
          <strong>{summary.chunkCount}</strong>
        </li>
        <li>
          <span>Memories</span>
          <strong>{summary.memoryCount}</strong>
        </li>
        <li>
          <span>Edges</span>
          <strong>{summary.edgeCount}</strong>
        </li>
        <li>
          <span>Leading type</span>
          <strong>{summary.leadingType}</strong>
        </li>
      </ul>
      {firstMemoryId ? (
        <Button
          onClick={() => void onInspect(firstMemoryId)}
          size="sm"
          type="button"
          variant="outline"
        >
          Inspect first chunk
        </Button>
      ) : null}
    </section>
  );
}

function MemoryDetail({
  memory,
  memories,
  neighbors,
  onForget,
  onInspect,
}: Readonly<{
  memory: Memory | null;
  memories: Memory[];
  neighbors: GraphEdge[];
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => Promise<void>;
}>) {
  if (!memory) {
    return <p className="muted">Select a memory to inspect its graph.</p>;
  }
  const neighborDetails = getMemoryNeighborDetails(memory, neighbors, memories);

  return (
    <div className="stack">
      <h2>Memory Detail</h2>
      <article className="memory">
        <p>{memory.content}</p>
        <MemoryMeta memory={memory} />
        <Button
          onClick={() => void onForget(memory.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          Forget
        </Button>
      </article>
      <h2>Neighbors</h2>
      {neighborDetails.length === 0 ? (
        <p className="muted">No graph neighbors yet.</p>
      ) : (
        <ul className="neighbor-list" aria-label="Graph neighbor relationships">
          {neighborDetails.map((detail) => (
            <li
              className="neighbor-card"
              key={`${detail.edge.sourceId}:${detail.edge.relationship}:${detail.edge.targetId}`}
            >
              <div className="neighbor-card-header">
                <span className="pill">{detail.edge.relationship}</span>
                <span>{detail.edge.weight.toFixed(2)}</span>
              </div>
              <div>
                <strong>
                  {detail.direction === "outgoing" ? "To" : "From"} ·{" "}
                  {detail.relatedMemory?.type ?? "External memory"}
                </strong>
                <p>
                  {detail.relatedMemory?.content ??
                    `Memory ${detail.relatedMemoryId}`}
                </p>
              </div>
              {detail.relatedMemory ? (
                <Button
                  onClick={() => void onInspect(detail.relatedMemoryId)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Inspect
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GraphStatsPanel({ stats }: Readonly<{ stats: GraphStats | null }>) {
  if (!stats) {
    return <p className="muted">Graph stats unavailable.</p>;
  }

  return (
    <div className="graph-stats-layout">
      <div className="stats-grid">
        <Stat label="Active" value={stats.activeMemories} />
        <Stat label="Historical" value={stats.historicalMemories} />
        <Stat label="Edges" value={stats.totalEdges} />
        <Stat label="Entities" value={stats.entityCount} />
      </div>
      <div className="relationship-health">
        <div>
          <span>Graph density</span>
          <strong>{stats.graphDensity.toFixed(3)}</strong>
          <small>{stats.relationshipCount} typed relationship classes</small>
        </div>
        <ul aria-label="Top graph relationships">
          {stats.relationshipDistribution.slice(0, 4).map((relationship) => (
            <li key={relationship.relationship}>
              <span>{relationship.label}</span>
              <strong>{relationship.count}</strong>
              <small>{relationship.category}</small>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function GraphOperationsPanel({
  metrics,
}: Readonly<{ metrics: DashboardMetrics }>) {
  const summary = getGraphOperationsSummary(metrics);

  return (
    <section
      aria-label="Graph operations dashboard"
      className="operations-panel"
    >
      <div>
        <span>Benchmark status</span>
        <strong>{summary.status}</strong>
        <small>{summary.traversalBudget}</small>
      </div>
      <div>
        <span>Average degree</span>
        <strong>{summary.averageDegree}</strong>
        <small>{summary.relationshipTypes} relationship types</small>
      </div>
      <div>
        <span>Fixture size</span>
        <strong>{summary.benchmarkSize}</strong>
        <small>active graph nodes</small>
      </div>
    </section>
  );
}

function GraphImportPanel({
  conflictPolicy,
  confirmTenantId,
  importMode,
  isImporting,
  isLoading,
  isPreviewing,
  lastImportResult,
  lastPreview,
  onConflictPolicyChange,
  onConfirmTenantIdChange,
  onImport,
  onModeChange,
  onPayloadChange,
  onPreview,
  payload,
}: Readonly<{
  conflictPolicy: "skip" | "overwrite" | "semantic_merge";
  confirmTenantId: string;
  importMode: "replace" | "merge";
  isImporting: boolean;
  isLoading: boolean;
  isPreviewing: boolean;
  lastImportResult: GraphImportResult | null;
  lastPreview: GraphImportPreviewResult | null;
  onConflictPolicyChange: (
    policy: "skip" | "overwrite" | "semantic_merge",
  ) => void;
  onConfirmTenantIdChange: (tenantId: string) => void;
  onImport: () => void;
  onModeChange: (mode: "replace" | "merge") => void;
  onPayloadChange: (payload: string) => void;
  onPreview: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  payload: string;
}>) {
  const summary = getGraphImportPreviewSummary(lastPreview);
  const fieldConflicts = lastPreview?.conflicts.fieldConflicts ?? [];
  const canPreview =
    confirmTenantId.trim().length > 0 &&
    payload.trim().length > 0 &&
    !isLoading &&
    !isPreviewing;
  const canImport =
    Boolean(lastPreview) &&
    lastPreview?.tenantId === confirmTenantId.trim() &&
    !isLoading &&
    !isImporting;

  return (
    <section
      aria-label="Graph import preview"
      className="operations-card graph-import-panel"
    >
      <div className="panel-title">
        <h2>Import Preview</h2>
        <Badge
          className={`graph-import-status ${summary.tone}`}
          variant={summary.tone === "good" ? "default" : "secondary"}
        >
          {summary.status}
        </Badge>
      </div>
      <form
        className="graph-import-form"
        onSubmit={(event) => void onPreview(event)}
      >
        <div className="field">
          <Label htmlFor="importConfirmTenantId">Confirm tenant id</Label>
          <Input
            id="importConfirmTenantId"
            onChange={(event) => onConfirmTenantIdChange(event.target.value)}
            placeholder="tenant-id"
            value={confirmTenantId}
          />
        </div>
        <div className="field">
          <Label htmlFor="importMode">Import mode</Label>
          <Select
            id="importMode"
            onChange={(event) =>
              onModeChange(event.target.value as "replace" | "merge")
            }
            value={importMode}
          >
            <option value="merge">Merge</option>
            <option value="replace">Replace</option>
          </Select>
        </div>
        <div className="field">
          <Label htmlFor="importConflictPolicy">Conflict policy</Label>
          <Select
            disabled={importMode === "replace"}
            id="importConflictPolicy"
            onChange={(event) =>
              onConflictPolicyChange(
                event.target.value as "skip" | "overwrite" | "semantic_merge",
              )
            }
            value={conflictPolicy}
          >
            <option value="skip">Skip changed duplicates</option>
            <option value="semantic_merge">Merge changed duplicates</option>
            <option value="overwrite">Overwrite changed duplicates</option>
          </Select>
        </div>
        <div className="field graph-import-payload">
          <Label htmlFor="importPayload">Graph export JSON</Label>
          <Textarea
            id="importPayload"
            onChange={(event) => onPayloadChange(event.target.value)}
            placeholder={`{"version":1,"exportedAt":"2026-07-18T00:00:00.000Z","memories":[],"edges":[]}`}
            value={payload}
          />
        </div>
        <div className="graph-import-actions">
          <Button disabled={!canPreview} type="submit" variant="outline">
            {isPreviewing ? "Previewing" : "Preview import"}
          </Button>
          <Button
            disabled={!canImport}
            onClick={() => onImport()}
            type="button"
            variant={
              lastPreview?.mode === "replace" ? "destructive" : "default"
            }
          >
            {isImporting ? "Importing" : "Import graph"}
          </Button>
        </div>
      </form>
      {lastPreview ? (
        <section
          aria-label="Graph import preview summary"
          className="source-result-panel"
        >
          <div className="panel-heading">
            <span>Previewed tenant</span>
            <strong>{lastPreview.tenantId}</strong>
          </div>
          <ul className="source-result-grid graph-import-summary-grid">
            <li>
              <span>Incoming</span>
              <strong>{summary.memoriesImported}</strong>
            </li>
            <li>
              <span>New</span>
              <strong>{summary.newMemories}</strong>
            </li>
            <li>
              <span>Changed</span>
              <strong>{summary.changedDuplicates}</strong>
            </li>
            <li>
              <span>Edges</span>
              <strong>{summary.edgesImported}</strong>
            </li>
            <li>
              <span>Would skip</span>
              <strong>{summary.memoriesSkipped}</strong>
            </li>
            <li>
              <span>Would overwrite</span>
              <strong>{summary.memoriesOverwritten}</strong>
            </li>
            <li>
              <span>Would merge</span>
              <strong>{summary.memoriesMerged}</strong>
            </li>
            <li>
              <span>Duplicates</span>
              <strong>{summary.duplicateMemories}</strong>
            </li>
            <li>
              <span>Would delete</span>
              <strong>{lastPreview.impact.wouldDelete.memories}</strong>
            </li>
          </ul>
          {fieldConflicts.length > 0 ? (
            <ul aria-label="Changed memory conflicts" className="conflict-list">
              {fieldConflicts.slice(0, 5).map((conflict) => (
                <li key={conflict.id}>
                  <span>{conflict.id}</span>
                  <strong>{conflict.fields.join(", ")}</strong>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : (
        <div className="source-result-panel empty">
          <span>No import preview</span>
          <p>Preview an export before restoring a tenant graph.</p>
        </div>
      )}
      {lastImportResult ? (
        <section
          aria-label="Graph import result"
          className="graph-import-result"
        >
          <span>
            Imported {lastImportResult.memoriesImported} memories and{" "}
            {lastImportResult.edgesImported} edges.
          </span>
          <span>
            Skipped {lastImportResult.memoriesSkipped ?? 0} and overwrote{" "}
            {lastImportResult.memoriesOverwritten ?? 0}.
          </span>
          <span>Merged {lastImportResult.memoriesMerged ?? 0} duplicates.</span>
          <span>
            Indexed {lastImportResult.activeMemoriesIndexed} memories.
          </span>
        </section>
      ) : null}
    </section>
  );
}

function Stat({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div className="stat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function MemoryMeta({ memory }: Readonly<{ memory: Memory }>) {
  return (
    <div className="meta">
      <span className="pill">{memory.type}</span>
      <span className="pill">{memory.status}</span>
      {memory.tags.map((tag) => (
        <span className="pill" key={tag}>
          {tag}
        </span>
      ))}
      {memory.entityIds.map((entityId) => (
        <span className="pill" key={entityId}>
          {entityId}
        </span>
      ))}
    </div>
  );
}

function McpSetup({
  sharedReadAccess,
  onSharedReadAccessChange,
  apiUrl,
  canManageClients,
  clientName,
  clients,
  connections,
  isCreatingClient,
  isDeletingClient,
  onClientNameChange,
  onCreateClient,
  onDeleteClient,
  onRevoke,
  onRedirectUrisChange,
  redirectUris,
}: Readonly<{
  apiUrl: string;
  sharedReadAccess: boolean;
  onSharedReadAccessChange: (value: boolean) => void;
  canManageClients: boolean;
  clientName: string;
  clients: OAuthClientRegistration[];
  connections: OAuthConnection[];
  isCreatingClient: boolean;
  isDeletingClient: boolean;
  onClientNameChange: (value: string) => void;
  onCreateClient: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onDeleteClient: (clientId: string) => Promise<void>;
  onRevoke: (clientId: string) => Promise<void>;
  onRedirectUrisChange: (value: string) => void;
  redirectUris: string;
}>) {
  const baseUrl = cleanBaseUrl(apiUrl);
  const mcpUrl = baseUrl ? `${baseUrl}/mcp` : "/mcp";
  const issuerUrl = baseUrl ? `${baseUrl}/api/auth` : "/api/auth";
  const authServerMetadataUrl = baseUrl
    ? `${baseUrl}/.well-known/oauth-authorization-server/api/auth`
    : "/.well-known/oauth-authorization-server/api/auth";
  const protectedResourceMetadataUrl = baseUrl
    ? `${baseUrl}/.well-known/oauth-protected-resource/mcp`
    : "/.well-known/oauth-protected-resource/mcp";
  const clientConfig = {
    transport: "streamable-http",
    url: mcpUrl,
    authorizationServer: authServerMetadataUrl,
    protectedResource: protectedResourceMetadataUrl,
    scopes: [
      "openid",
      "profile",
      "memory:read",
      "memory:write",
      ...(sharedReadAccess ? ["memory:shared:read"] : []),
    ],
  };
  return (
    <div className="stack">
      <div className="panel-title">
        <h2>MCP</h2>
      </div>
      <div className="settings-grid">
        <div className="field">
          <Label htmlFor="mcpUrl">Server URL</Label>
          <Input id="mcpUrl" readOnly value={mcpUrl} />
        </div>
        <div className="field">
          <Label htmlFor="issuer">OAuth issuer</Label>
          <Input id="issuer" readOnly value={issuerUrl} />
        </div>
        <div className="field">
          <Label htmlFor="authorizationMetadata">Authorization metadata</Label>
          <Input
            id="authorizationMetadata"
            readOnly
            value={authServerMetadataUrl}
          />
        </div>
        <div className="field">
          <Label htmlFor="resourceMetadata">Protected resource metadata</Label>
          <Input
            id="resourceMetadata"
            readOnly
            value={protectedResourceMetadataUrl}
          />
        </div>
      </div>
      <pre className="context">{JSON.stringify(clientConfig, null, 2)}</pre>
      <div className="panel-title">
        <h2>Registrations</h2>
      </div>
      <form className="settings-grid" onSubmit={onCreateClient}>
        <label className="field settings-grid-wide">
          <span>
            <input
              type="checkbox"
              checked={sharedReadAccess}
              onChange={(event) =>
                onSharedReadAccessChange(event.target.checked)
              }
            />{" "}
            Allow reading accepted teams’ shared memories
          </span>
          <small>
            Optional memory:shared:read scope. The client still needs your OAuth
            consent; membership and share revocation remain enforced.
          </small>
        </label>
        <div className="field">
          <Label htmlFor="oauthClientName">Client name</Label>
          <Input
            disabled={!canManageClients}
            id="oauthClientName"
            onChange={(event) => onClientNameChange(event.target.value)}
            placeholder="Cursor MCP"
            value={clientName}
          />
        </div>
        <div className="field settings-grid-wide">
          <Label htmlFor="oauthRedirectUris">Redirect URIs</Label>
          <Textarea
            disabled={!canManageClients}
            id="oauthRedirectUris"
            onChange={(event) => onRedirectUrisChange(event.target.value)}
            placeholder="http://127.0.0.1:39123/callback"
            value={redirectUris}
          />
        </div>
        <div className="field form-action">
          <Button
            disabled={!canManageClients || isCreatingClient}
            type="submit"
          >
            {isCreatingClient ? "Creating..." : "Create client"}
          </Button>
        </div>
      </form>
      {!canManageClients ? (
        <div className="empty-state compact">
          <h3>Sign in to register clients</h3>
          <p>
            Persistent OAuth clients are owned by hosted Better Auth users, not
            local development tenant headers.
          </p>
        </div>
      ) : null}
      {canManageClients && clients.length === 0 ? (
        <div className="empty-state compact">
          <h3>No registered clients</h3>
          <p>
            Create a public PKCE client for Cursor, Claude, MCP Inspector, or
            another MCP host.
          </p>
        </div>
      ) : clients.length > 0 ? (
        <div className="memory-list">
          {clients.map((client) => (
            <article className="memory compact" key={client.clientId}>
              <div className="meta">
                <span className="pill">{client.name}</span>
                <span className="pill">
                  {client.disabled ? "disabled" : "active"}
                </span>
                {client.scopes.map((scope) => (
                  <span className="pill" key={scope}>
                    {scope}
                  </span>
                ))}
              </div>
              <pre className="context">{client.clientId}</pre>
              <div className="meta">
                {client.redirectUris.map((uri) => (
                  <span className="pill" key={uri}>
                    {uri}
                  </span>
                ))}
              </div>
              <Button
                disabled={client.disabled || isDeletingClient}
                onClick={() => void onDeleteClient(client.clientId)}
                size="sm"
                type="button"
                variant="outline"
              >
                {client.disabled ? "Disabled" : "Disable"}
              </Button>
            </article>
          ))}
        </div>
      ) : null}
      <div className="panel-title">
        <h2>Connections</h2>
      </div>
      {connections.length === 0 ? (
        <div className="empty-state compact">
          <h3>No authorized clients</h3>
          <p>
            Authorize an MCP client through OAuth and its grant will appear here
            for revocation.
          </p>
        </div>
      ) : (
        <div className="memory-list">
          {connections.map((connection) => (
            <article className="memory compact" key={connection.clientId}>
              <div className="meta">
                <span className="pill">{connection.name}</span>
                {connection.scopes.map((scope) => (
                  <span className="pill" key={scope}>
                    {scope}
                  </span>
                ))}
              </div>
              <pre className="context">{connection.clientId}</pre>
              <Button
                onClick={() => void onRevoke(connection.clientId)}
                size="sm"
                type="button"
                variant="outline"
              >
                Revoke
              </Button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function formatBindingLabel(value: string) {
  return value
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (letter) => letter.toUpperCase());
}

function formatProviderStatus(
  provider?: ReadinessSnapshot["auth"]["socialProviders"]["github"],
) {
  switch (provider?.status) {
    case "ready":
      return "ready";
    case "partial":
      return "partial";
    case "missing":
      return "not configured";
    default:
      return "unknown";
  }
}

function formatWarningLabel(value: string) {
  if (value === "rerank_model_requires_workers_ai") {
    return "Rerank model requires Workers AI";
  }
  if (value === "github_oauth_provider_partial") {
    return "GitHub OAuth provider is missing an id or secret";
  }
  if (value === "google_oauth_provider_partial") {
    return "Google OAuth provider is missing an id or secret";
  }

  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatSemanticIndexStatus(
  status?: ReadinessSnapshot["semanticIndex"]["status"],
) {
  switch (status) {
    case "current":
      return "Current";
    case "needs_repair":
      return "Needs repair";
    case "unchecked":
      return "Needs check";
    case "unconfigured":
      return "Unconfigured";
    default:
      return "Loading";
  }
}

function formatRerankCardValue(rerank: ReadinessSnapshot["rerank"] | null) {
  switch (rerank?.status) {
    case "enabled":
      return `${rerank.timeoutMs}ms budget`;
    case "misconfigured":
      return "Workers AI missing";
    case "disabled":
      return "Deterministic fallback";
    default:
      return "Loading";
  }
}

function parseTags(value: string) {
  return value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function parseRedirectUris(value: string) {
  return value
    .split(/[\n,]/)
    .map((uri) => uri.trim())
    .filter(Boolean);
}

function parseConversationTranscript(
  value: string,
): ConversationMessageInput[] {
  const messages = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseConversationLine);

  return messages.length > 0
    ? messages
    : [
        {
          role: "user",
          content: value.trim(),
        },
      ];
}

function parseConversationLine(line: string): ConversationMessageInput {
  const match = /^(system|developer|user|assistant|tool)\s*:\s*(.+)$/i.exec(
    line,
  );
  if (!match) {
    return {
      role: "user",
      content: line,
    };
  }

  return {
    role: match[1].toLowerCase() as ConversationMessageInput["role"],
    content: match[2].trim(),
  };
}

function useLocalStorage(key: string, initialValue: string) {
  const [value, setValue] = useState(initialValue);
  const [hasLoaded, setHasLoaded] = useState(false);

  useEffect(() => {
    setValue(window.localStorage.getItem(key) ?? initialValue);
    setHasLoaded(true);
  }, [initialValue, key]);

  useEffect(() => {
    if (!hasLoaded) {
      return;
    }

    window.localStorage.setItem(key, value);
  }, [hasLoaded, key, value]);

  return [value, setValue, hasLoaded] as const;
}

function useHasMounted() {
  const [hasMounted, setHasMounted] = useState(false);

  useEffect(() => {
    setHasMounted(true);
  }, []);

  return hasMounted;
}

function ErrorBanner({
  className = "error",
  message,
}: Readonly<{ className?: string; message: string }>) {
  const marker = " Request an increase via GitHub: ";
  const markerIndex = message.indexOf(marker);
  const inlineUrl =
    markerIndex >= 0
      ? safeGitHubIssueUrl(message.slice(markerIndex + marker.length).trim())
      : undefined;
  const displayMessage =
    inlineUrl && markerIndex >= 0 ? message.slice(0, markerIndex) : message;

  return (
    <div className={className} role="alert">
      <span>{displayMessage}</span>
      {inlineUrl ? (
        <>
          {" "}
          <a
            className="underline underline-offset-4 font-medium"
            href={inlineUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Request a higher limit on GitHub
          </a>
        </>
      ) : null}
    </div>
  );
}

function formatError(error: unknown) {
  if (error instanceof OpenMemoryApiError) {
    return `${error.status}: ${error.message}`;
  }

  return error instanceof Error ? error.message : "Unexpected error";
}

async function getSession(apiUrl: string) {
  const response = await fetch(`${cleanBaseUrl(apiUrl)}/api/auth/get-session`, {
    credentials: "include",
  });

  if (!response.ok) {
    return null;
  }

  const data = (await response.json()) as { user?: AuthUser } | null;
  return data?.user ?? null;
}

async function authRequest(
  apiUrl: string,
  path: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(`${cleanBaseUrl(apiUrl)}${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }
}

function cleanBaseUrl(apiUrl: string) {
  return apiUrl.replace(/\/+$/, "");
}

function parseView(value: unknown): View {
  return typeof value === "string" && value in VIEW_LABELS
    ? (value as View)
    : "recall";
}

function parseMemoryId(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseSearchTextParam(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseMemoryTypeParam(value: unknown) {
  return typeof value === "string" && value.trim() && value !== "all"
    ? value
    : undefined;
}

function parseRelationshipParam(value: unknown) {
  return typeof value === "string" && value.trim() && value !== "all"
    ? value
    : undefined;
}

function parseMemorySortParam(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }

  const [columnId, direction] = value.split(".");
  if (
    columnId &&
    MEMORY_SORT_COLUMNS.has(columnId) &&
    (direction === "asc" || direction === "desc")
  ) {
    return `${columnId}.${direction}`;
  }

  return undefined;
}

function parseMemorySort(value: string | undefined): MemoryTableSorting {
  const parsed = parseMemorySortParam(value);
  if (!parsed) {
    return [...DEFAULT_MEMORY_SORT];
  }

  const [columnId, direction] = parsed.split(".");
  return [{ id: columnId, desc: direction === "desc" }];
}

function serializeMemorySort(sorting: MemoryTableSorting) {
  const [firstSort] = sorting;
  if (!firstSort || !MEMORY_SORT_COLUMNS.has(firstSort.id)) {
    return undefined;
  }

  if (firstSort.id === "updatedAt" && firstSort.desc) {
    return undefined;
  }

  return `${firstSort.id}.${firstSort.desc ? "desc" : "asc"}`;
}
