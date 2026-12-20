# 003 — Split 3,470-line monolith into real TanStack Start SSR file-based routes

- **Status**: DONE (feat/tanstack-start-ssr-routes)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Maintainability & architecture
- **Rule**: react-doctor/no-giant-component, react-doctor/no-high-complexity-react-function, react-doctor/prefer-dynamic-import
- **Estimated scope**: ~18–24 files (large architectural refactor; execute after Plans 001 & 002)

## Problem

Despite listing `@tanstack/react-start` and `@tanstack/react-router` in `apps/web/package.json:17-18`, the entire frontend lives in a single 3,470-line file `apps/web/src/routes/index.tsx` using a `?view=` query parameter switch (`recall | graph | ingest | lab | mcp | operations | admin`) and a pre-rendered static `index.html` SPA shell (`scripts/render-web-shell.ts` + `wrangler.jsonc:18-20` `"not_found_handling": "single-page-application"`).

This creates five compounding defects confirmed by React Doctor and our architecture audit:
1. **Giant, high-complexity components**:
   - `Home` (`apps/web/src/routes/index.tsx:196-1865`): 1,669 lines, cyclomatic complexity 125, cognitive complexity 137, nesting depth 7 (`no-giant-component`, `no-high-complexity-react-function`).
   - `OperationsReadiness` (`apps/web/src/routes/index.tsx:2030-2357`): 327 lines, cyclomatic complexity 43 (`no-giant-component`, `no-high-complexity-react-function`).
   - `GraphImportPanel` (`apps/web/src/routes/index.tsx:2709-2924`): cyclomatic complexity 18 (`no-high-complexity-react-function`).
   - `AdminWorkspace` (`apps/web/src/admin-components.tsx:210-717`): 507 lines, cyclomatic complexity 50 (`no-giant-component`, `no-high-complexity-react-function`).
   - `DashboardOverview` (`apps/web/src/dashboard-overview.tsx:23`): >300 lines + eager `recharts` import (`no-giant-component`, `prefer-dynamic-import`).
2. **State blast radius**: All 13 `useQuery` hooks, 14 `useMutation` hooks, and ~35 `useState` hooks execute inside `Home` on every route, even when viewing Settings, Operations, or Memory Lab.
3. **No real SSR request handling**: `wrangler.jsonc:18-36` serves a static pre-rendered `index.html` built at compile time via `scripts/render-web-shell.ts:17-21`, so server-rendered HTML always renders the default `?view=recall` skeleton instead of matching the requested route, and `Home` has to guard `routeSearch` behind `hasMounted` (`apps/web/src/routes/index.tsx:198-209`).
4. **No route-level error boundaries**: `apps/web/src/router.tsx:4-10` omits `defaultErrorComponent` and `defaultNotFoundComponent`, so any unhandled render error crashes the entire app into a blank screen.
5. **No request cancellation on route/query change**: `queryFn` callbacks in `apps/web/src/routes/index.tsx:355-426` ignore TanStack Query's `{ signal }` argument, and `packages/client/src/index.ts:544-650` does not forward `AbortSignal` to `fetch`.

Current code (verbatim):

```tsx
// apps/web/src/router.tsx:1-16 — current
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    getScrollRestorationKey: (location) => location.pathname,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
```

```tsx
// apps/web/src/routes/index.tsx:144-169 — current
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
```

```jsonc
// wrangler.jsonc:18-36 — current
  "assets": {
    "directory": "./apps/web/dist/client",
    "not_found_handling": "single-page-application",
    "run_worker_first": [
      "/api",
      "/api/*",
      "/v1",
      "/v1/*",
      "/mcp",
      "/mcp/*",
      "/health",
      "/health/ready",
      "/login",
      "/consent",
      "/consent/*",
      "/.well-known",
      "/.well-known/*"
    ]
  },
```

**Canonical React Doctor guidance** (`bunx react-doctor@latest rules explain`):
- `no-giant-component`: *"Pull each section into its own component so the parent is easier to read, test, and change."*
- `no-high-complexity-react-function`: *"Extract independent render branches and state logic into focused components or hooks until the control flow is easy to follow."*
- `prefer-dynamic-import`: *"Load it only when needed: `const Component = dynamic(() => import('library'), { ssr: false })` from next/dynamic, or React.lazy()."*

## Target

### 1. Real TanStack Start file-based route tree with path params

Replace the single `?view=` switch with a pathless workspace layout route (`_workspace.tsx`) and dedicated file-based routes with automatic code splitting (`autoCodeSplitting: true` in TanStack Start/Router Vite plugin) plus legacy `?view=` redirect compatibility on `/` so existing bookmarks and links keep working:

```text
apps/web/src/
  router.tsx                             # QueryClient context + defaultErrorComponent + defaultNotFoundComponent
  routes/
    __root.tsx                           # HTML shell, QueryProvider, Toaster, Router context
    _workspace.tsx                       # SidebarNav, mobile Drawer, top Header, Remember dialog, connection/session context, <Outlet />
    _workspace/
      index.tsx                          # "/" — Memories + Recall + collapsible Analytics (redirects legacy ?view=... to canonical path)
      memories.$memoryId.tsx             # "/memories/$memoryId" — Memory detail + neighbors view
      brain.tsx                          # "/brain" — Brain Knowledge Map layout + graph stats/import/export
      brain.$memoryId.tsx                # "/brain/$memoryId" — Brain Knowledge Map focused on $memoryId
      connect.tsx                        # "/connect" — MCP Setup index (default client)
      connect.$client.tsx                # "/connect/$client" — MCP Setup targeted for a specific client preset (cursor, claude, inspector, etc.)
      lab.tsx                            # "/lab" — Memory Lab index
      lab.$preset.tsx                    # "/lab/$preset" — Memory Lab focused on preset slug
      ingest.tsx                         # "/ingest" — Source & conversation ingestion
      operations.tsx                     # "/operations" — Operations readiness (split into ReadinessGrid, TenantMcpSummary, DiagnosticsCollapsible, BindingsWarnings)
      settings.tsx                       # "/settings" — Account, Usage, Profile, Runtime, Workspace, TeamPanel, MCP Grants, Delete Account (split out of giant AdminWorkspace)
      operator.tsx                       # "/operator" — Operator diagnostics / maintenance entry (or links to operations/index repair)
  features/
    workspace/
      connection-context.tsx             # Shared API URL, local tenant, in-memory token, OpenMemory client, sessionQuery, identityScope
      query-keys.ts                      # Typed queryKey factories & shared queryOptions (with AbortSignal)
      remember-dialog.tsx                # Extracted capture modal
      sidebar-nav.tsx                    # Extracted SidebarNav using TanStack <Link to="..."> with activeProps
    memories/
      memories-page.tsx
      memory-detail.tsx
      onboarding-empty-state.tsx
    brain/
      graph-import-panel.tsx             # Split into GraphImportForm + GraphImportPreviewSummary
      graph-stats-panel.tsx
    operations/
      operations-readiness.tsx           # Split so no function exceeds 150 lines / complexity 15
    settings/
      account-card.tsx
      usage-tier-card.tsx
      profile-card.tsx
      runtime-card.tsx
      workspace-name-card.tsx
      oauth-grants-card.tsx
      delete-account-card.tsx
```

### 2. Real TanStack Start SSR on Cloudflare Workers

Wire the TanStack Start server handler (`apps/web/dist/server/server.js`) so non-API page routes are genuinely server-rendered on every request (no more compile-time `index.html` snapshot for `?view=recall`):

- **Option A (Preferred — single Worker deployment matching `wrangler.jsonc`)**:
  Have `apps/api/src/index.ts` fall through non-API / non-asset GET requests to the built TanStack Start Worker `fetch(request)` handler (or mount static assets `/assets/*` via `env.ASSETS` first, then API/MCP/auth routes, then TanStack Start SSR `webServer.fetch(request)` with the hardened CSP headers from Plan 001). Remove `"not_found_handling": "single-page-application"` and keep `assets.directory = "./apps/web/dist/client"` for hashed `/assets/*` and `/favicon.svg` static files.
- **Option B (Dedicated TanStack Start Cloudflare Worker)**:
  Deploy `apps/web` as its own Cloudflare Worker using `@cloudflare/vite-plugin` + `tanstackStart()` with a Service Binding to `openmemory-api`. (Only choose Option B if single-Worker bundle size exceeds Cloudflare Workers' 3 MB / 10 MB compressed limit.)

### 3. Router error boundary, NotFound boundary, and `AbortSignal` propagation

```tsx
// apps/web/src/router.tsx — target
import { QueryClient } from "@tanstack/react-query";
import { createRouter, Link } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: 1,
        staleTime: 15_000,
      },
    },
  });
}

function RouteErrorFallback({
  error,
  reset,
}: Readonly<{ error: unknown; reset: () => void }>) {
  const message =
    error instanceof Error ? error.message : "An unexpected error occurred.";
  return (
    <div className="mx-auto my-12 max-w-lg rounded-xl border border-red-200 bg-red-50 p-6 text-red-900" role="alert">
      <h2 className="text-base font-semibold">Something went wrong</h2>
      <p className="mt-2 text-sm">{message}</p>
      <div className="mt-4 flex gap-2">
        <button
          className="rounded-md bg-zinc-950 px-3 py-1.5 text-sm font-medium text-white"
          onClick={reset}
          type="button"
        >
          Try again
        </button>
        <Link
          className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-950"
          to="/"
        >
          Back to Memories
        </Link>
      </div>
    </div>
  );
}

function RouteNotFound() {
  return (
    <div className="mx-auto my-12 max-w-lg rounded-xl border border-zinc-200 bg-white p-6">
      <h2 className="text-base font-semibold text-zinc-950">Page not found</h2>
      <p className="mt-2 text-sm text-zinc-600">
        The requested OpenMemory view does not exist.
      </p>
      <Link
        className="mt-4 inline-flex rounded-md bg-zinc-950 px-3 py-1.5 text-sm font-medium text-white"
        to="/"
      >
        Go to Memories
      </Link>
    </div>
  );
}

export function getRouter() {
  const queryClient = createAppQueryClient();
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultErrorComponent: RouteErrorFallback,
    defaultNotFoundComponent: RouteNotFound,
    scrollRestoration: true,
    getScrollRestorationKey: (location) => location.pathname,
  });
}
```

```ts
// packages/client/src/index.ts — target AbortSignal plumbing on read methods
// Add optional `{ signal?: AbortSignal }` to OpenMemoryClient read methods:
// listMemories, listAllMemories, getMemory, getNeighbors, listAllGraphEdges,
// getGraphStats, getGraphRelationships, getProfile, getContext, getAccount,
// getReadiness, listOAuthConnections, listOAuthClients, listWorkspaces,
// listTeamMembers, listSharedMemories, searchSharedMemories.
// Pass `fetch: { signal }` into Eden `treaty` calls and `{ signal }` into `teamRequest`.
```

```tsx
// Example query definition using AbortSignal — target
export const memoriesQueryOptions = (
  api: OpenMemoryClient,
  queryScope: readonly [{ dashboardScope: string }],
  enabled: boolean,
) => ({
  enabled,
  queryKey: ["openmemory", "memories", ...queryScope] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api.listAllMemories({ signal }),
});
```

### 4. Dynamic `recharts` boundary

Move the Recharts charts out of `apps/web/src/dashboard-overview.tsx` into `apps/web/src/features/memories/overview-charts.tsx` loaded via `React.lazy` inside `DashboardOverview`, and split `DashboardOverview` into focused card subcomponents (`ActivityCard`, `TypeDistributionCard`, `LifecycleCard`, `ReadinessSignalsGrid`) so neither `no-giant-component` nor `prefer-dynamic-import` triggers.

## Repo conventions to follow

- Follow `apps/web/src/routes/__root.tsx:12-25` (`createRootRoute`, `HeadContent`, `Outlet`, `Scripts`) and `apps/web/src/routeTree.gen.ts` (auto-generated by TanStack Start Vite plugin — never hand-edit).
- Use `createFileRoute("/_workspace/...")` from `@tanstack/react-router` in every file under `apps/web/src/routes/`.
- Preserve existing `data-testid` attributes (`active-view-title`, `hosted-signin-banner`), ARIA landmarks (`aria-label="Main navigation"`, `aria-label="Workspace sidebar"`), and page headings (`Memories`, `Brain`, `Ingest`, `Memory Lab`, `MCP Setup`, `Operations`, `Settings`) so Playwright specs keep matching.
- Imitate `apps/web/src/dashboard-components.tsx:33-45` for `React.lazy` + error fallback wrapper style.

## Steps

1. **Client `AbortSignal` support**: Update `packages/client/src/index.ts` read methods (`listMemories`, `listAllMemories`, `getMemory`, `getNeighbors`, `listAllGraphEdges`, `getGraphStats`, `getGraphRelationships`, `getProfile`, `getContext`, `getAccount`, `getReadiness`, `listOAuthConnections`, `listOAuthClients`, and `teamRequest` callers) to accept an optional `signal?: AbortSignal` and pass it to `fetch`/Eden. Add unit coverage in `packages/client/src/index.test.ts`.
2. **Router + QueryClient context + boundaries**: Update `apps/web/src/router.tsx` and `apps/web/src/routes/__root.tsx` (`createRootRouteWithContext<{ queryClient: QueryClient }>()`) with `defaultErrorComponent` and `defaultNotFoundComponent`. Remove redundant `useState(() => new QueryClient(...))` in `QueryProvider` if the router owns `queryClient` (pass `router.options.context.queryClient` into `QueryClientProvider`).
3. **Workspace connection & query modules**: Extract `apps/web/src/features/workspace/connection-context.tsx` and `apps/web/src/features/workspace/query-keys.ts` (wiring `{ signal }` into every `queryFn`).
4. **Create `_workspace.tsx` layout route**: Move sidebar (`SidebarNav` converted to TanStack `<Link>` with `activeProps`), mobile `Dialog`, top `<header>`, quota bar, `RememberDialog`, and `<Outlet />` into `apps/web/src/routes/_workspace.tsx`.
5. **Create all file-based child routes under `apps/web/src/routes/_workspace/`**:
   - `index.tsx` (`/`): Memories + Recall + collapsible Analytics. Include a `beforeLoad` redirect mapping legacy `/?view=graph&memoryId=X` -> `/brain/X`, `/?view=graph` -> `/brain`, `/?view=ingest` -> `/ingest`, `/?view=lab` -> `/lab`, `/?view=mcp` -> `/connect`, `/?view=operations` -> `/operations`, `/?view=admin` -> `/settings`.
   - `memories.$memoryId.tsx` (`/memories/$memoryId`): Focused memory detail & neighbor traversal.
   - `brain.tsx` (`/brain`) and `brain.$memoryId.tsx` (`/brain/$memoryId`): Knowledge map, stats, export/repair, and split `GraphImportPanel`.
   - `connect.tsx` (`/connect`) and `connect.$client.tsx` (`/connect/$client`): MCP Setup + client-specific snippets + OAuth client registrations.
   - `lab.tsx` (`/lab`) and `lab.$preset.tsx` (`/lab/$preset`): Memory Lab panel.
   - `ingest.tsx` (`/ingest`): Source & conversation ingestion form + summary panel.
   - `operations.tsx` (`/operations`): Split `OperationsReadiness` into `<150`-line subcomponents.
   - `settings.tsx` (`/settings`): Split `AdminWorkspace` (507 lines) into focused card components under `apps/web/src/features/settings/` + `<TeamPanel />`.
   - `operator.tsx` (`/operator`): Dedicated operator diagnostics / index maintenance surface.
6. **Split `DashboardOverview` & lazy-load `recharts`**: Split `apps/web/src/dashboard-overview.tsx` into `overview-charts.tsx` (lazy-loaded) + subcomponents under `apps/web/src/features/memories/` so `recharts` is only loaded when the Analytics collapsible opens and `DashboardOverview` is <200 lines.
7. **Enable real TanStack Start SSR**:
   - Configure `tanstackStart()` in `apps/web/vite.config.ts` with `autoCodeSplitting: true` and Cloudflare-compatible server output.
   - Wire SSR request handling in `apps/api/src/index.ts` (Option A) or dedicated Worker (Option B) so `GET /`, `/brain`, `/ingest`, `/lab`, `/connect`, `/operations`, `/settings`, `/memories/$memoryId`, `/brain/$memoryId`, `/operator` return live SSR HTML with matching `<title>` and route markup (and CSP headers from Plan 001).
   - Retire or adapt `scripts/render-web-shell.ts` and `scripts/check-web-bundle.ts` to match the real SSR build artifacts.
8. **Update Playwright E2E specs**: Update URL assertions in `apps/web/e2e/dashboard.spec.ts`, `apps/web/e2e/brain-and-lab.spec.ts`, `apps/web/e2e/layout-and-shell.spec.ts`, `apps/web/e2e/team-sharing.spec.ts`, and `apps/web/e2e/tiers-and-cta.spec.ts` to test canonical paths (`/brain`, `/lab`, `/settings`, etc.) AND add a regression test verifying legacy `/?view=graph` redirects cleanly to `/brain`.
9. Re-read `git diff` and remove dead code from the deleted monolith `apps/web/src/routes/index.tsx`.

## Boundaries

- Do NOT break existing `/api/*`, `/v1/*`, `/mcp/*`, `/login`, `/consent`, `/health*`, or `/.well-known/*` endpoints on `apps/api`.
- Do NOT break legacy `/?view=...` URLs — redirect them cleanly in `beforeLoad`.
- Do NOT exceed the bundle budgets in `scripts/check-web-bundle.ts` (entry chunk <= 380 kB, async chunks <= 500 kB).
- Do NOT add new UI frameworks or state libraries (stick to TanStack Start, Router, Query, Table, and `@openmemory/ui`).
- STOP if `apps/web/src/routes/index.tsx`, `apps/web/vite.config.ts`, or `wrangler.jsonc` has drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears `no-giant-component` and `no-high-complexity-react-function` on `Home`, `OperationsReadiness`, `GraphImportPanel`, `AdminWorkspace`, `DashboardOverview`, plus `prefer-dynamic-import` on `dashboard-overview.tsx`; score increases significantly and never regresses.
  - `bun run build` passes including `web:bundle:check`.
  - `bun run verify` and `bun run format:check` pass.
  - `bun run test:e2e:local` passes across all 9 Playwright specs.
- **Behavior check**:
  1. `curl -s http://127.0.0.1:54150/brain` and `curl -s http://127.0.0.1:54150/operations` return HTTP 200 with server-rendered route HTML (not a generic recall shell).
  2. Navigate across `/`, `/brain`, `/brain/<id>`, `/memories/<id>`, `/ingest`, `/lab`, `/connect`, `/operations`, `/settings`, `/operator`; confirm browser Network tab loads route-specific JS chunks on demand and aborts in-flight queries when navigating away rapidly.
  3. Visit `/?view=lab` and confirm redirect to `/lab`.
  4. Visit `/nonexistent-route` and confirm `RouteNotFound` renders cleanly with a working link back to `/`.
  5. Open React DevTools Profiler + "Highlight updates": typing in the Recall search box on `/` only re-renders the Memories route subtree — Sidebar, Header, and unmounted views do not render.
- **Done when**: All targeted `no-giant-component`, `no-high-complexity-react-function`, and `prefer-dynamic-import` diagnostics are cleared, real SSR serves every file-based route, `AbortSignal` cancels stale fetches, error/not-found boundaries work, and all verification checks pass.
