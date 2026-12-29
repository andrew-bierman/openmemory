# 006 — Decouple Brain Graph selection from topology, eliminate effect chains, and paginate node list

- **Status**: DONE (selection/topology decoupled, effect chains removed, helpers extracted, node-list paginated, and hover-stable memoized sections/callbacks complete)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Performance
- **Rule**: react-doctor/no-effect-chain, react-doctor/only-export-components, react-doctor/no-locale-format-in-render
- **Estimated scope**: 4–5 files (`apps/web/src/brain-graph.tsx`, `apps/web/src/brain-graph-3d.tsx`, `apps/web/src/brain-graph-utils.ts`, `apps/web/src/dashboard-model.ts`, `apps/web/src/dashboard-model.test.ts`; ~210 lines changed)

## Problem

`BrainKnowledgeMap` (`apps/web/src/brain-graph.tsx`) and `BrainGraph3D` (`apps/web/src/brain-graph-3d.tsx`) suffer from four compounding runtime bugs and performance regressions:

1. **Clicking a node resets the 2D/3D force simulation mid-camera-flight (`apps/web/src/brain-graph.tsx:335-343, 474-508`, `apps/web/src/brain-graph-3d.tsx:66-72, 129-156`)**:
   `selectedMemoryId` is passed into `getKnowledgeMap(timeFilteredMemories, neighbors, selectedMemoryId, ...)`, which bakes `isSelected` and `size` into `baseGraph` -> `graph` -> `graph2DData` / `graph3DNodes` -> `graphData`. When the user clicks a 3D node, `handleNodeClick` starts a 750ms `cameraPosition(...)` flight and calls `onInspect(node.id)`. When `selectedMemoryId` updates milliseconds later, `graph3DNodes` creates a brand-new array and `BrainGraph3D`'s `graphData` memo clones every node without `(x, y, z)`, restarting the D3 simulation and teleporting nodes away from the camera.
2. **8 prop-mirror `useState` + 8 `useEffect` hooks trigger `react-doctor/no-effect-chain` (`apps/web/src/brain-graph.tsx:202-260, 625-649`)**:
   `renderer`, `colorBy`, `nodeSizing`, `showEdgeLabels`, `showOrphans`, `linkParticles`, `repulsionStrength`, and `linkDistance` are duplicated in local state and synced via 8 separate `useEffect`s whenever `memoryLabConfig.visualization.*` changes, which in turn chains into the physics `useEffect` at lines 625-649 (`"one useEffect changes repulsionStrength, which sets off this one"`).
3. **Unstable inline hover/canvas callbacks (`apps/web/src/brain-graph.tsx:1028-1166`, `apps/web/src/brain-graph-3d.tsx:173-237`) and unbounded `.graph-node-list` DOM (`apps/web/src/brain-graph.tsx:1264-1283`)**:
   Hovering any node triggers `setHoveredNodeId`, re-rendering the entire 1,290-line `BrainKnowledgeMap`, recreating all inline arrow callbacks passed to `<ForceGraph2D>` / `<ForceGraph3D>`, and re-rendering every single `.graph-node-card` button in `.graph-node-list` (O(N) DOM nodes with no cap or pagination).
4. **Fast Refresh & SSR hygiene warnings (`apps/web/src/brain-graph.tsx:63, 84, 115, 1361`)**:
   Exporting pure helpers `getBrainNodeColor`, `getBrainColorLegend`, and `detectWebGLSupport` from a component file triggers 3 `react-doctor/only-export-components` warnings. Calling `date.toLocaleDateString(undefined, ...)` / `date.toLocaleString(undefined, ...)` without explicit `locale`/`timeZone` triggers `react-doctor/no-locale-format-in-render` at line 1361.

Current code (verbatim):

```tsx
// apps/web/src/brain-graph.tsx:202-260 — current (8 prop-mirror states + 8 sync effects)
  const [renderer, setRenderer] = useState<BrainRenderer>(
    memoryLabConfig.visualization.defaultRenderer,
  );
  const [colorBy, setColorBy] = useState<BrainColorBy>(
    memoryLabConfig.visualization.colorBy,
  );
  const [nodeSizing, setNodeSizing] = useState<BrainNodeSizing>(
    memoryLabConfig.visualization.nodeSizing,
  );
  const [showEdgeLabels, setShowEdgeLabels] = useState(
    memoryLabConfig.visualization.showEdgeLabels,
  );
  const [showOrphans, setShowOrphans] = useState(
    memoryLabConfig.visualization.showOrphans,
  );
  const [linkParticles, setLinkParticles] = useState(
    memoryLabConfig.visualization.linkParticles,
  );
  const [repulsionStrength, setRepulsionStrength] = useState(
    memoryLabConfig.visualization.repulsionStrength,
  );
  const [linkDistance, setLinkDistance] = useState(
    memoryLabConfig.visualization.linkDistance,
  );
  ...
  useEffect(() => {
    setRenderer(memoryLabConfig.visualization.defaultRenderer);
  }, [memoryLabConfig.visualization.defaultRenderer]);
  useEffect(() => {
    setColorBy(memoryLabConfig.visualization.colorBy);
  }, [memoryLabConfig.visualization.colorBy]);
  useEffect(() => {
    setNodeSizing(memoryLabConfig.visualization.nodeSizing);
  }, [memoryLabConfig.visualization.nodeSizing]);
  useEffect(() => {
    setShowEdgeLabels(memoryLabConfig.visualization.showEdgeLabels);
  }, [memoryLabConfig.visualization.showEdgeLabels]);
  useEffect(() => {
    setShowOrphans(memoryLabConfig.visualization.showOrphans);
  }, [memoryLabConfig.visualization.showOrphans]);
  useEffect(() => {
    setLinkParticles(memoryLabConfig.visualization.linkParticles);
  }, [memoryLabConfig.visualization.linkParticles]);
  useEffect(() => {
    setRepulsionStrength(memoryLabConfig.visualization.repulsionStrength);
  }, [memoryLabConfig.visualization.repulsionStrength]);
  useEffect(() => {
    setLinkDistance(memoryLabConfig.visualization.linkDistance);
  }, [memoryLabConfig.visualization.linkDistance]);
```

```tsx
// apps/web/src/brain-graph.tsx:335-343 — current (selectedMemoryId baked into topology)
  const baseGraph = useMemo(
    () =>
      getKnowledgeMap(timeFilteredMemories, neighbors, selectedMemoryId, {
        relationship: "all",
        search: graphSearch,
        type: graphType,
      }),
    [graphSearch, graphType, neighbors, selectedMemoryId, timeFilteredMemories],
  );
```

```tsx
// apps/web/src/brain-graph-3d.tsx:66-72 — current (clones nodes whenever nodes prop changes)
  const graphData = useMemo(
    () => ({
      nodes: nodes.map((node) => ({ ...node })),
      links: links.map((link) => ({ ...link })),
    }),
    [links, nodes],
  );
```

```tsx
// apps/web/src/brain-graph.tsx:1264-1283 — current (unbounded node list)
      <div className="graph-node-list">
        {graph.nodes.map((node) => (
          <button
            className={
              node.isSelected ? "graph-node-card selected" : "graph-node-card"
            }
            key={node.id}
            onClick={() => void onInspect(node.id)}
            type="button"
          >
            ...
          </button>
        ))}
      </div>
```

```ts
// apps/web/src/brain-graph.tsx:1355-1379 — current
function formatShortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
```

**Canonical React Doctor guidance** (`bunx react-doctor@latest rules explain`):
- `no-effect-chain`: *"Compute as much as possible during render (e.g. `const isGameOver = round > 5`) and write all related state inside the event handler that originally fires the chain. Each effect link adds an extra render and makes the code rigid as requirements evolve"*
- `only-export-components`: *"Move non-component exports out of component files so Fast Refresh can preserve component state instead of full-reloading."*
- `no-locale-format-in-render`: *"Format locale/timezone-dependent values in a post-mount useEffect + state, or pass an explicit locale and timeZone so the server and the browser render the same text."*

## Target

1. **Extract pure helpers to `apps/web/src/brain-graph-utils.ts`**: Move `TYPE_COLORS`, `REGION_COLORS`, `LIFECYCLE_COLORS`, `getBrainNodeColor`, `getBrainColorLegend`, `detectWebGLSupport`, `truncateGraphLabel`, `getCompactMemoryText`, and UTC-deterministic `formatShortDate` / `formatTimelineStamp` (`toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })`) into `apps/web/src/brain-graph-utils.ts`.
2. **Eliminate all 8 prop-mirror `useState` + `useEffect` chains**: Read visualization controls directly from `memoryLabConfig.visualization` when `onUpdateMemoryLabConfig` is provided, and store only sparse local overrides (`Partial<MemoryLabConfig["visualization"]>`) in a single `useState` when `onUpdateMemoryLabConfig` is omitted. Every toggle/slider handler calls `updateVisualization(patch)` directly inside the event handler — zero prop-sync `useEffect`s!
3. **Decouple `selectedMemoryId` from topology `graphData`**:
   - Compute `baseGraph` with `getKnowledgeMap(timeFilteredMemories, neighbors, null, { relationship: "all", search: graphSearch, type: graphType })` (independent of `selectedMemoryId`!).
   - Keep `selectedMemoryId` out of `computeNodeRadius`, `graph2DData`, `graph3DNodes`, and `graphData`.
   - Pass `selectedMemoryId` as a dedicated prop to `BrainGraph3D`, and compute selected highlight/radius inside render/accessor callbacks (`node.id === selectedMemoryId`) in both 2D (`nodeCanvasObject`, `nodeVal`) and 3D (`nodeColor`, `nodeVal`).
   - Compute `selectedNode` via `graph.nodes.find((node) => node.id === selectedMemoryId) ?? null` and `selectedRelationships` via `getSelectedNodeRelationships(graph, selectedMemoryId)` (add optional `selectedMemoryId?: string | null` parameter to `getSelectedNodeRelationships` in `apps/web/src/dashboard-model.ts:421-428` while remaining backward-compatible when omitted).
4. **Stabilize hover/canvas callbacks**:
   - Memoize `handle2DNodeHover`, `handle2DNodeClick`, `handle2DNodeCanvasObject`, `handle2DLinkColor`, `handle2DLinkParticles`, `handle2DLinkCanvasObject`, and `handleWebGLError` in `BrainKnowledgeMap` with `useCallback`.
   - In `BrainGraph3D`, wrap `linkColor`, `linkDirectionalParticles`, `linkWidth`, `nodeColor`, `nodeVal`, `nodeLabel`, `linkLabel`, and `onNodeHover` in `useCallback` (preserving HTML escaping from Plan 001!).
5. **Paginate `.graph-node-list`**: Render a memoized `GraphNodeList` component capped at `visibleNodeLimit` (default `24`, incrementing by `24` via a "Show more nodes" button, always pinning the selected node first if it's beyond the page cap).

```tsx
// apps/web/src/brain-graph.tsx — target: zero prop-mirror effects
  const [localVisOverrides, setLocalVisOverrides] = useState<
    Partial<MemoryLabConfig["visualization"]>
  >({});
  const visualization = onUpdateMemoryLabConfig
    ? memoryLabConfig.visualization
    : { ...memoryLabConfig.visualization, ...localVisOverrides };
  const {
    colorBy,
    defaultRenderer: renderer,
    linkDistance,
    linkParticles,
    nodeSizing,
    repulsionStrength,
    showEdgeLabels,
    showOrphans,
  } = visualization;

  const updateVisualization = useCallback(
    (patch: Partial<MemoryLabConfig["visualization"]>) => {
      if (onUpdateMemoryLabConfig) {
        onUpdateMemoryLabConfig((prev) => ({
          ...prev,
          visualization: { ...prev.visualization, ...patch },
        }));
      } else {
        setLocalVisOverrides((prev) => ({ ...prev, ...patch }));
      }
    },
    [onUpdateMemoryLabConfig],
  );
```

```tsx
// apps/web/src/brain-graph.tsx — target: topology independent of selectedMemoryId
  const baseGraph = useMemo(
    () =>
      getKnowledgeMap(timeFilteredMemories, neighbors, null, {
        relationship: "all",
        search: graphSearch,
        type: graphType,
      }),
    [graphSearch, graphType, neighbors, timeFilteredMemories],
  );
```

```tsx
// apps/web/src/brain-graph-3d.tsx — target: selectedMemoryId as separate prop, not in Brain3DNode
export type Brain3DNode = {
  color: string;
  degree: number;
  id: string;
  label: string;
  radius: number;
  region: string;
  title: string;
  type: string;
  x?: number;
  y?: number;
  z?: number;
};
// Inside BrainGraph3D props: add `selectedMemoryId: string | null;`
// Inside nodeColor callback:
      const nodeColor = useCallback(
        (rawNode: object) => {
          const node = rawNode as Brain3DNode;
          if (node.id === selectedMemoryId) {
            return "#38bdf8";
          }
          if (hasHighlightFocus && !highlightedNodeIds.has(node.id)) {
            return "#3f3f46";
          }
          return node.color;
        },
        [hasHighlightFocus, highlightedNodeIds, selectedMemoryId],
      );
// Inside nodeVal callback:
      const nodeVal = useCallback(
        (rawNode: object) => {
          const node = rawNode as Brain3DNode;
          const scale = Math.max(1.2, node.radius * 0.45);
          return node.id === selectedMemoryId ? scale * 1.35 : scale;
        },
        [selectedMemoryId],
      );
```

```ts
// apps/web/src/brain-graph-utils.ts — target deterministic date formatting
export function formatShortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatTimelineStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
}
```

## Repo conventions to follow

- Imitate `apps/web/src/dashboard-model.ts` for pure graph/data utility modules and `apps/web/src/dashboard-model.test.ts` for unit tests.
- Keep `WebGLErrorBoundary` as a non-exported class inside `apps/web/src/brain-graph.tsx` (or move to its own component file).
- Check `apps/web/e2e/brain-and-lab.spec.ts:87-100`: it asserts `.graph-node-card` count `4` for a 4-node graph and tests `Brain Region` legend, `Time-Travel`, and `3D Brain` toggle — keep all labels, `aria-label`s, and class names intact.

## Steps

1. Create `apps/web/src/brain-graph-utils.ts` containing `getBrainNodeColor`, `getBrainColorLegend`, `detectWebGLSupport`, `truncateGraphLabel`, `getCompactMemoryText`, `formatShortDate` (with `"en-US"` + `timeZone: "UTC"`), and `formatTimelineStamp` (with `"en-US"` + `timeZone: "UTC"`). Update any callers importing those helpers from `./brain-graph` (grep across `apps/web/` first!).
2. Update `getSelectedNodeRelationships` in `apps/web/src/dashboard-model.ts:421-428` to accept an optional second parameter `selectedMemoryId?: string | null` so it resolves `selectedMemoryId ? graph.nodes.find((n) => n.id === selectedMemoryId) : graph.nodes.find((n) => n.isSelected)`. Add a unit test in `apps/web/src/dashboard-model.test.ts`.
3. Refactor `apps/web/src/brain-graph.tsx`:
   - Remove the 8 prop-mirror `useState` + 8 `useEffect` hooks (lines 202-260) and replace with `visualization` derived from `memoryLabConfig.visualization` + `updateVisualization` callback.
   - Update all toolbar/drawer controls (`handleRendererChange`, `handleColorByChange`, switches, sliders, node-sizing select) to call `updateVisualization(...)`.
   - Pass `null` as `selectedMemoryId` to `getKnowledgeMap` at line 337; decouple `selectedMemoryId` from `graph` orphan filter (or include `node.id === selectedMemoryId` only if needed without regenerating positions), `computeNodeRadius`, `graph2DData`, and `graph3DNodes`.
   - Use `node.id === selectedMemoryId` inside 2D `nodeCanvasObject` and `nodeVal`, and pass `selectedMemoryId` prop to `ForceGraph3DView`.
   - Wrap ForceGraph2D callbacks in `useCallback`.
   - Extract `GraphNodeList` (wrapped in `React.memo`) with 24-card pagination + "Show more" button.
4. Refactor `apps/web/src/brain-graph-3d.tsx`:
   - Remove `isSelected` from `Brain3DNode`, add `selectedMemoryId: string | null` to `BrainGraph3DProps`.
   - Wrap `linkColor`, `linkDirectionalParticles`, `linkWidth`, `nodeColor`, `nodeVal`, `nodeLabel`, `linkLabel`, and `onNodeHover` in `useCallback` (retaining `escapeHtmlText` from Plan 001).
5. Re-read `git diff` and remove unrelated churn.

## Boundaries

- Do NOT alter `MemoryLabConfig` schema in `@openmemory/core`.
- Do NOT break 2D/3D fallback behavior when WebGL is unavailable.
- Do NOT add dependencies.
- STOP if `apps/web/src/brain-graph.tsx` or `apps/web/src/brain-graph-3d.tsx` has drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears `react-doctor/no-effect-chain` (`brain-graph.tsx:625`), all 3 `react-doctor/only-export-components` warnings (`brain-graph.tsx:63, 84, 115`), and `react-doctor/no-locale-format-in-render` (`brain-graph.tsx:1361`); score does not regress.
  - `bun run --cwd apps/web test`, `bun run verify`, and `bun run format:check` pass.
  - `bun run test:e2e:local` (`apps/web/e2e/brain-and-lab.spec.ts`) passes.
- **Behavior check (React DevTools Profiler + "Highlight updates" required)**:
  1. Open **Brain** view (`/?view=graph` or `/brain`), switch to **3D Brain** mode, wait for simulation to settle, and click a node: confirm the camera flies smoothly to the clicked node and **nodes do not jump or restart simulation**.
  2. Hover across multiple nodes in 2D and 3D mode with React DevTools **"Highlight updates"** enabled: confirm `GraphExplorerControls` and `GraphNodeList` do not flash on hover, and Profiler shows only lightweight highlight updates without recreating `graphData`.
  3. Open the **Display** drawer and drag the **Repulsion** slider: confirm physics updates in a single effect cycle (no double-render effect chain).
  4. With > 24 memories in the graph, confirm `.graph-node-list` renders 24 cards initially plus a "Show more" button that expands the list incrementally.
- **Done when**: All 5 targeted React Doctor diagnostics in `brain-graph.tsx` are cleared, clicking a 3D node no longer resets the simulation mid-flight, Profiler confirms stable `graphData` on selection/hover, and all tests/E2E pass.
