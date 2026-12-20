# 005 — Stabilize Home memo dependencies, table callbacks, and MemoryDataTable search performance

- **Status**: DONE (feat/tanstack-start-ssr-routes)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Performance
- **Rule**: react-doctor/exhaustive-deps
- **Estimated scope**: 2 files (`apps/web/src/routes/index.tsx`, `apps/web/src/dashboard-components.tsx`; ~95 lines changed)

## Problem

On every render of `Home` (`apps/web/src/routes/index.tsx`), fallback `[]` literals create fresh array references whenever query data is still loading or undefined (`lines 427, 429, 451-453`). React Doctor flags four `react-doctor/exhaustive-deps` warnings at `apps/web/src/routes/index.tsx:461, 465, 469, 473` because `memories` is unstable on every render, invalidating `dashboardMetrics`, `recentActivity`, `typeDistribution`, and `lifecycleDistribution` memos every time.

In addition, two hot-path allocations compound on every keystroke in the **Memories** table:
1. `inspectMemory` and `forget` (`apps/web/src/routes/index.tsx:896-907`) are plain functions recreated on every render and passed to `MemoryDataTable` (`lines 1538, 1540`), where `columns = useMemo(..., [onForget, onInspect])` (`apps/web/src/dashboard-components.tsx:84-158`) rebuilds the entire TanStack Table column definition array on every render of `Home`.
2. Typing into the "Filter memories" `<Input>` (`apps/web/src/dashboard-components.tsx:220-225`) immediately calls `onGlobalFilterChange` -> `navigate({ replace: true, search: ... })` on every keystroke AND runs `globalFilterFn` (`lines 166-183`), which allocates a new array, joins `content + type + status + tags + entityIds`, and calls `.toLowerCase()` for **every row** on **every keystroke**.

Current code (verbatim):

```tsx
// apps/web/src/routes/index.tsx:427-474 — current
  const memories = memoriesQuery.data ?? [];
  const selectedMemory = selectedMemoryQuery.data ?? null;
  const neighbors = neighborsQuery.data ?? [];
  const allGraphEdges = useMemo(() => {
    const graphEdges = graphEdgesQuery.data ?? [];
    const selectedNeighbors = neighborsQuery.data ?? [];
...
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
```

```tsx
// apps/web/src/routes/index.tsx:896-907 — current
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
```

```tsx
// apps/web/src/dashboard-components.tsx:166-194 — current
    globalFilterFn: (row, _columnId, filterValue) => {
      const needle = String(filterValue).trim().toLowerCase();
      if (!needle) {
        return true;
      }

      const memory = row.original;
      return [
        memory.content,
        memory.type,
        memory.status,
        ...memory.tags,
        ...memory.entityIds,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    },
    initialState: {
      pagination: { pageIndex: 0, pageSize: 5 },
    },
    onGlobalFilterChange: (updater) => {
      const nextValue =
        typeof updater === "function" ? updater(globalFilter) : updater;
      onGlobalFilterChange(String(nextValue));
    },
    onSortingChange,
    state: { globalFilter, sorting },
```

**Canonical React Doctor guidance** (`bunx react-doctor@latest rules explain exhaustive-deps`):
*"If the missing value is recreated every render, move it inside the hook or stabilize it before adding it to deps."*

## Target

1. Hoist module-level typed `EMPTY_*` constants in `apps/web/src/routes/index.tsx` so `memories`, `neighbors`, `graphRelationships`, `oauthConnections`, and `oauthClients` are referentially stable across renders.
2. Wrap `inspectMemory` and `forget` in `useCallback` (depending only on `selectMemory` and `forgetMemoryMutation.mutateAsync`) so `MemoryDataTable`'s `columns` memo never churns on unrelated `Home` state updates.
3. In `apps/web/src/dashboard-components.tsx`:
   - Precompute a `Map<string, string>` (`searchIndexById`) once per `filteredMemories` change, mapping each `memory.id` to its lowercased searchable string.
   - Use local input state (`searchDraft`) + `useDeferredValue(searchDraft)` for the TanStack Table `globalFilter` state, and debounce URL search-param synchronization (`onGlobalFilterChange`) by 200ms (with cleanup on unmount and external URL sync when `globalFilter` changes outside typing) so typing stays 60fps even with 500+ memories.

```tsx
// apps/web/src/routes/index.tsx — target module-level constants (near line 107)
const EMPTY_MEMORIES: Memory[] = [];
const EMPTY_GRAPH_EDGES: GraphEdge[] = [];
const EMPTY_RELATIONSHIPS: GraphRelationshipDefinition[] = [];
const EMPTY_OAUTH_CONNECTIONS: OAuthConnection[] = [];
const EMPTY_OAUTH_CLIENTS: OAuthClientRegistration[] = [];
```

```tsx
// apps/web/src/routes/index.tsx:427-454 — target
  const memories = memoriesQuery.data ?? EMPTY_MEMORIES;
  const selectedMemory = selectedMemoryQuery.data ?? null;
  const neighbors = neighborsQuery.data ?? EMPTY_GRAPH_EDGES;
  const allGraphEdges = useMemo(() => {
    const graphEdges = graphEdgesQuery.data ?? EMPTY_GRAPH_EDGES;
    const selectedNeighbors = neighborsQuery.data ?? EMPTY_GRAPH_EDGES;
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
  const graphRelationships =
    graphRelationshipsQuery.data ?? EMPTY_RELATIONSHIPS;
  const oauthConnections =
    oauthConnectionsQuery.data ?? EMPTY_OAUTH_CONNECTIONS;
  const oauthClients = oauthClientsQuery.data ?? EMPTY_OAUTH_CLIENTS;
```

```tsx
// apps/web/src/routes/index.tsx:896-907 — target
  const inspectMemory = useCallback(
    async (id: string) => {
      selectMemory(id);
    },
    [selectMemory],
  );

  const forgetMemoryMutateAsync = forgetMemoryMutation.mutateAsync;
  const forget = useCallback(
    async (id: string) => {
      try {
        await forgetMemoryMutateAsync(id);
        toast.success("Memory forgotten");
      } catch {
        // Handled by mutation onError.
      }
    },
    [forgetMemoryMutateAsync],
  );
```

```tsx
// apps/web/src/dashboard-components.tsx — target precomputed index + deferred/debounced filter
  const [searchDraft, setSearchDraft] = useState(globalFilter);
  const deferredSearch = useDeferredValue(searchDraft);
  const lastCommittedFilterRef = useRef(globalFilter);

  useEffect(() => {
    if (globalFilter !== lastCommittedFilterRef.current) {
      lastCommittedFilterRef.current = globalFilter;
      setSearchDraft(globalFilter);
    }
  }, [globalFilter]);

  useEffect(() => {
    if (searchDraft === lastCommittedFilterRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      lastCommittedFilterRef.current = searchDraft;
      onGlobalFilterChange(searchDraft);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [onGlobalFilterChange, searchDraft]);

  const searchIndexById = useMemo(() => {
    const index = new Map<string, string>();
    for (const memory of filteredMemories) {
      index.set(
        memory.id,
        [
          memory.content,
          memory.type,
          memory.status,
          ...memory.tags,
          ...memory.entityIds,
        ]
          .join(" ")
          .toLowerCase(),
      );
    }
    return index;
  }, [filteredMemories]);

  const globalFilterFn = useCallback(
    (row: { original: Memory }, _columnId: string, filterValue: unknown) => {
      const needle = String(filterValue).trim().toLowerCase();
      if (!needle) {
        return true;
      }
      return (searchIndexById.get(row.original.id) ?? "").includes(needle);
    },
    [searchIndexById],
  );
```

And in `useReactTable` (`apps/web/src/dashboard-components.tsx:159-194`):
- Pass `globalFilterFn` (memoized)
- Pass `state: { globalFilter: deferredSearch, sorting }`
- Bind the `<Input>` at lines 220-225 to `value={searchDraft}` and `onChange={(event) => setSearchDraft(event.target.value)}`.

## Repo conventions to follow

- Follow `apps/web/src/routes/index.tsx:107, 135-142, 174-194` for module-scope constant hoisting (`INITIAL_ACTIVITY_NOW`, `OVERVIEW_SKELETON_TILES`, `DEFAULT_MEMORY_SORT`, `DEFAULT_DASHBOARD_SEARCH`).
- Imitate `apps/web/src/routes/index.tsx:537-676` for `useCallback` stability around router navigation handlers.
- Keep `GraphRelationshipDefinition` imported from `@openmemory/client` in `apps/web/src/routes/index.tsx:1-18` (add to the existing type import block).

## Steps

1. In `apps/web/src/routes/index.tsx`:
   - Import `type GraphRelationshipDefinition` from `@openmemory/client`.
   - Define `EMPTY_MEMORIES`, `EMPTY_GRAPH_EDGES`, `EMPTY_RELATIONSHIPS`, `EMPTY_OAUTH_CONNECTIONS`, `EMPTY_OAUTH_CLIENTS` at module scope right after `INITIAL_ACTIVITY_NOW`.
   - Replace `?? []` fallbacks at lines 427, 429, 431, 432, 451, 452, 453 with the hoisted `EMPTY_*` constants.
   - Convert `inspectMemory` (line 896) and `forget` (line 900) to `useCallback`.
2. In `apps/web/src/dashboard-components.tsx`:
   - Import `useCallback`, `useDeferredValue`, `useEffect`, `useRef`, `useState` from `"react"`.
   - Add `searchDraft`, `deferredSearch`, debounced URL commit effect, `searchIndexById` `useMemo`, and memoized `globalFilterFn`.
   - Wire `state: { globalFilter: deferredSearch, sorting }` into `useReactTable` and `value={searchDraft}` / `onChange={(event) => setSearchDraft(event.target.value)}` into the search `<Input>` at lines 220-225.
3. Re-read `git diff` and verify no unrelated churn.

## Boundaries

- Do NOT change the `MemoryDataTable` prop signature or URL search param name (`memorySearch`).
- Do NOT add dependencies.
- Keep default pagination (`pageSize: 5`) and existing sort/type-filter behavior identical.
- STOP if the cited lines in `apps/web/src/routes/index.tsx` or `apps/web/src/dashboard-components.tsx` have drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears all 4 `react-doctor/exhaustive-deps` warnings (`routes/index.tsx:461, 465, 469, 473`) and score does not regress.
  - `bun run verify` and `bun run format:check` pass.
  - `bun run test:e2e:local` (especially `apps/web/e2e/dashboard.spec.ts`) passes — verify typing into "Filter memories" still updates the filtered row count and syncs `memorySearch` into the URL.
- **Behavior check (React DevTools Profiler + "Highlight updates" required)**:
  1. Seed >= 200 memories locally (or use an existing seeded tenant) and open `/` with React DevTools Profiler recording and **"Highlight updates when components render"** enabled.
  2. **Before vs. After**:
     - Open/close the **Remember** dialog or type in the **Recall query** box: confirm `dashboardMetrics`, `recentActivity`, `typeDistribution`, `lifecycleDistribution` do **not** recompute and `MemoryDataTable` column definitions keep stable references.
     - Rapidly type `"cloudflare graph"` into **Filter memories**: confirm input stays lag-free, URL updates once after 200ms pause instead of 16 router navigations, and Profiler commit duration for `MemoryDataTable` drops visibly compared to baseline.
- **Done when**: All 4 `exhaustive-deps` diagnostics are cleared, Profiler confirms reduced commit cost and zero redundant memo recomputations during typing/modal toggles, URL sync still works after debounce, and all checks pass.
