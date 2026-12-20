# 004 — Fix mutation re-entry guards, cache invalidations, sign-out race, storage guards, and invalid Date crash

- **Status**: DONE (feat/tanstack-start-ssr-routes)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Bugs & correctness
- **Rule**: react-doctor/no-async-event-handler-without-reentry-guard, react-doctor/query-mutation-missing-invalidation
- **Estimated scope**: 3 files (`apps/web/src/routes/index.tsx`, `apps/web/src/dashboard-model.ts`, `apps/web/src/dashboard-model.test.ts`; ~120 lines changed)

## Problem

Five correctness bugs can corrupt data, show stale UI, or crash the dashboard at runtime:

1. **Missing re-entry guards on `remember` and `ingest` (`apps/web/src/routes/index.tsx:853-894`)** — flagged by `react-doctor/no-async-event-handler-without-reentry-guard`:
   Double-clicking Submit or double-pressing Enter before React re-renders with `isLoading === true` fires duplicate `POST /v1/memories` or `POST /v1/sources/ingest` writes, creating duplicate memories.
2. **Missing/incomplete cache invalidations (`apps/web/src/routes/index.tsx:499-520, 818-823`)** — flagged by `react-doctor/query-mutation-missing-invalidation`:
   - `repairIndexMutation` (`lines 818-823`) updates only local `lastIndexRepair` state and never invalidates `["openmemory", "readiness"]` or `["openmemory", "graph-stats"]`, leaving the Operations / Overview semantic index status stuck on "Needs repair".
   - `invalidateDashboard` (`lines 499-520`) forgets `["openmemory", "memory"]`, `["openmemory", "neighbors"]`, and `["openmemory", "graph-relationships"]`, so forgetting or editing a selected memory leaves stale `MemoryDetail` / neighbor cards on screen, and every mutation unnecessarily refetches unrelated queries (like `oauth-clients` when saving a memory).
3. **Race condition in `signOut()` (`apps/web/src/routes/index.tsx:909-933`)**:
   `authMutation` has `onSuccess: invalidateDashboard` (`line 733`). When `signOut()` awaits `authMutation.mutateAsync(...)`, `invalidateDashboard()` starts refetches for all queries under the old `queryScope` **in parallel** with `signOut()` trying to overwrite them with `setQueryData(..., null / [])`. Furthermore, `signOut()` never calls `queryClient.cancelQueries(...)` or clears `["openmemory", "readiness"]`, `["openmemory", "graph-stats"]`, `["openmemory", "graph-edges"]`, `["openmemory", "memory"]`, or `["openmemory", "neighbors"]`.
4. **Unguarded `window.localStorage` calls (`apps/web/src/routes/index.tsx:231, 235, 239, 3306, 3315`)**:
   Unlike `apps/web/src/memory-lab-store.tsx:23-33, 41-48` which wraps `localStorage` in `try/catch`, `setApiUrl`, the `apiUrl` init effect, and `useLocalStorage` call `window.localStorage.getItem`/`setItem` unguarded — throwing `SecurityError` / `QuotaExceededError` in Safari private browsing or embedded iframes with storage blocked.
5. **Uncaught `RangeError: Invalid time value` in `getRecentActivity` (`apps/web/src/dashboard-model.ts:54-60`)**:
   `new Date(memory.createdAt).toISOString()` throws synchronously during render if any memory record has a malformed or missing `createdAt` string, crashing the entire dashboard.

Current code (verbatim):

```tsx
// apps/web/src/routes/index.tsx:818-823 — current
  const repairIndexMutation = useMutation({
    mutationFn: api.repairIndex,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: (result) => setLastIndexRepair(result),
  });
```

```tsx
// apps/web/src/routes/index.tsx:853-894 — current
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
```

```tsx
// apps/web/src/routes/index.tsx:723-734 & 909-933 — current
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
...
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
```

```ts
// apps/web/src/dashboard-model.ts:54-60 — current
  for (const memory of memories) {
    const key = new Date(memory.createdAt).toISOString().slice(0, 10);
    const day = dayByKey.get(key);
    if (day) {
      day.count += 1;
    }
  }
```

**Canonical React Doctor guidance** (`bunx react-doctor@latest rules explain`):
- `no-async-event-handler-without-reentry-guard`: *"An async onClick/onSubmit handler on a host control that awaits a mutating request and sets state only afterward stays interactive across the await, so a double-click fires the write twice. Add a leading `if (busy) return` guard, or set a flag before the await inside `try` and reset it in `finally` while the control is disabled."*
- `query-mutation-missing-invalidation`: *"Add `onSuccess: () => queryClient.invalidateQueries({ queryKey: ['...'] })` so cached data stays in sync after the mutation"*

## Target

1. **Re-entry guards**: Guard `remember`, `ingest`, `forget`, `signOut`, `createManagedOAuthClient`, `renameCurrentWorkspace`, `saveCurrentProfile`, `deleteCurrentAccount`, `previewImportGraph`, `importGraph`, and `repairIndex` with a leading `if (<mutation>.isPending) return;` check (plus a ref lock `rememberInFlightRef` / `ingestInFlightRef` to close the synchronous pre-render double-Enter window).
2. **Scoped invalidation helpers + `repairIndexMutation` invalidation**:
   Split `invalidateDashboard` into domain-scoped invalidators (`invalidateMemoryGraph`, `invalidateOAuth`, `invalidateAccount`, `invalidateReadiness`) and include `["openmemory", "memory"]`, `["openmemory", "neighbors"]`, and `["openmemory", "graph-relationships"]` in `invalidateMemoryGraph` and `invalidateDashboard`. Wire `repairIndexMutation.onSuccess` to invalidate `["openmemory", "readiness"]` and `["openmemory", "graph-stats"]`.
3. **Race-free `signOut()`**: Remove `onSuccess: invalidateDashboard` from `authMutation` (or create a dedicated `signOutMutation`). On sign-out success, `await queryClient.cancelQueries({ queryKey: ["openmemory"] })`, clear all tenant-scoped caches (`removeQueries` for tenant queries, `setQueryData(["openmemory", "session", apiBaseUrl], null)`), and only invalidate `["openmemory", "session", apiBaseUrl]` if needed — never re-fetching private tenant data after signing out.
4. **Guarded `localStorage` helpers**: Use `safeGetStorageItem` / `safeSetStorageItem` with `try/catch` everywhere in `apps/web/src/routes/index.tsx`.
5. **Validated `Date` parsing in `getRecentActivity`**: Guard both `now` and `memory.createdAt` with `Number.isNaN(date.getTime())` before calling `.toISOString()`.

```tsx
// apps/web/src/routes/index.tsx — target: scoped invalidators + repairIndexMutation
  const invalidateMemoryGraph = useCallback(async () => {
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
        queryKey: ["openmemory", "graph-relationships"],
      }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "memory"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "neighbors"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "readiness"] }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "context"] }),
    ]);
  }, [queryClient]);

  const invalidateOAuth = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "oauth-connections"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["openmemory", "oauth-clients"],
      }),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "account"] }),
    ]);
  }, [queryClient]);

  const invalidateDashboard = useCallback(async () => {
    await Promise.all([
      invalidateMemoryGraph(),
      invalidateOAuth(),
      queryClient.invalidateQueries({ queryKey: ["openmemory", "session"] }),
    ]);
  }, [invalidateMemoryGraph, invalidateOAuth, queryClient]);
```

```tsx
// apps/web/src/routes/index.tsx:818-823 — target
  const repairIndexMutation = useMutation({
    mutationFn: api.repairIndex,
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: async (result) => {
      setLastIndexRepair(result);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["openmemory", "readiness"] }),
        queryClient.invalidateQueries({
          queryKey: ["openmemory", "graph-stats"],
        }),
      ]);
    },
  });
```

```tsx
// apps/web/src/routes/index.tsx:853-894 — target
  const rememberInFlightRef = useRef(false);
  const ingestInFlightRef = useRef(false);

  async function remember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rememberInFlightRef.current || createMemoryMutation.isPending) {
      return;
    }
    rememberInFlightRef.current = true;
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
    } finally {
      rememberInFlightRef.current = false;
    }
  }

  async function ingest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ingestInFlightRef.current || ingestSourceMutation.isPending) {
      return;
    }
    ingestInFlightRef.current = true;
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
    } finally {
      ingestInFlightRef.current = false;
    }
  }
```

```tsx
// apps/web/src/routes/index.tsx — target race-free signOut
  const signOutMutation = useMutation({
    mutationFn: () => authRequest(apiBaseUrl, "/api/auth/sign-out", {}),
    onError: (caught) => setError(formatError(caught)),
    onMutate: () => setError(null),
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: ["openmemory"] });
      queryClient.setQueryData(["openmemory", "session", apiBaseUrl], null);
      queryClient.removeQueries({
        predicate: (query) =>
          query.queryKey[0] === "openmemory" && query.queryKey[1] !== "session",
      });
    },
  });

  async function signOut() {
    if (signOutMutation.isPending) {
      return;
    }
    try {
      await signOutMutation.mutateAsync();
    } catch {
      // Handled by mutation onError.
    }
  }
```

```ts
// apps/web/src/dashboard-model.ts:36-67 — target
export function getRecentActivity(
  memories: Memory[],
  now = new Date(),
): ActivityPoint[] {
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(safeNow);
    date.setDate(safeNow.getDate() - (6 - index));
    return {
      key: date.toISOString().slice(0, 10),
      label: date
        .toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short" })
        .slice(0, 3),
      count: 0,
      percent: 0,
    };
  });
  const dayByKey = new Map(days.map((day) => [day.key, day]));

  for (const memory of memories) {
    const createdAt = new Date(memory.createdAt);
    if (Number.isNaN(createdAt.getTime())) {
      continue;
    }
    const key = createdAt.toISOString().slice(0, 10);
    const day = dayByKey.get(key);
    if (day) {
      day.count += 1;
    }
  }

  const max = Math.max(1, ...days.map((day) => day.count));
  return days.map((day) => ({
    ...day,
    percent: Math.round((day.count / max) * 100),
  }));
}
```

```ts
// apps/web/src/routes/index.tsx — target guarded storage helpers
function safeGetLocalStorage(key: string): string | null {
  try {
    return typeof window !== "undefined"
      ? window.localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function safeSetLocalStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}
```

## Repo conventions to follow

- Imitate `apps/web/src/memory-lab-store.tsx:22-49` for guarded `window.localStorage` access (`try { ... } catch { // Ignore storage quota / private mode failures. }`).
- Imitate `apps/web/src/brain-graph.tsx:1355-1360` (`Number.isNaN(date.getTime())`) for safe date validation.
- Follow `apps/web/src/dashboard-model.test.ts:76-95` for `getRecentActivity` unit test structure.
- Note: if Plan 002 already landed, keep `setToken("")` inside `signOutMutation.onSuccess`. If Plan 003 already split `routes/index.tsx`, apply these edits to the extracted mutation hooks in `apps/web/src/features/`.

## Steps

1. In `apps/web/src/routes/index.tsx`:
   - Import `useRef` from `"react"` (if not already imported).
   - Add `safeGetLocalStorage` and `safeSetLocalStorage` and replace direct `window.localStorage.getItem`/`setItem` calls at lines 231, 235, 239, 3306, and 3315.
   - Add scoped invalidators `invalidateMemoryGraph`, `invalidateOAuth`, and update `invalidateDashboard` (lines 499-520) so `memory`, `neighbors`, and `graph-relationships` are included; wire each mutation (`createMemoryMutation`, `ingestSourceMutation`, `forgetMemoryMutation`, `importGraphMutation`, `revokeOAuthMutation`, `createOAuthClientMutation`, `deleteOAuthClientMutation`, `renameWorkspaceMutation`, `updateProfileMutation`) to its matching scoped invalidator.
   - Update `repairIndexMutation` (lines 818-823) `onSuccess` to invalidate `["openmemory", "readiness"]` and `["openmemory", "graph-stats"]`.
   - Replace `authMutation` + `signOut` (lines 723-734, 909-933) with `signOutMutation` that cancels in-flight queries and removes non-session caches instead of firing `invalidateDashboard`.
   - Add re-entry guards (`rememberInFlightRef` / `ingestInFlightRef` + `.isPending` checks) to `remember` (line 853) and `ingest` (line 875), and `.isPending` guards to `createManagedOAuthClient`, `renameCurrentWorkspace`, `saveCurrentProfile`, `deleteCurrentAccount`, `previewImportGraph`, `importGraph`, and `repairIndex`.
2. In `apps/web/src/dashboard-model.ts:36-67`, guard `now` and `new Date(memory.createdAt)` against `NaN` timestamps in `getRecentActivity`.
3. Add a unit test in `apps/web/src/dashboard-model.test.ts` verifying `getRecentActivity` ignores memories with `createdAt: "not-a-date"` or `""` without throwing and still counts valid memories accurately.
4. Re-read `git diff` and remove unrelated churn.

## Boundaries

- Do NOT change API request/response schemas or backend endpoints.
- Do NOT add dependencies.
- Preserve existing toast notifications (`"Memory saved"`, `"Source ingested"`, `"Memory forgotten"`).
- STOP if the cited lines in `apps/web/src/routes/index.tsx` or `apps/web/src/dashboard-model.ts` have drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears both `react-doctor/no-async-event-handler-without-reentry-guard` diagnostics (`routes/index.tsx:856`, `routes/index.tsx:878`) and `react-doctor/query-mutation-missing-invalidation` (`routes/index.tsx:818`), and the score does not regress.
  - `bun run --cwd apps/web test` passes (including the new invalid-date test in `dashboard-model.test.ts`).
  - `bun run verify` and `bun run format:check` pass.
- **Behavior check**:
  1. Open the **Remember** modal, throttle network to Slow 3G in DevTools, type a memory, and rapidly double-click **Save memory** (or double-press Enter) — confirm only **one** `POST /v1/memories` request is sent.
  2. Repeat on **Ingest** view — confirm only **one** ingest request is sent.
  3. On **Brain** view, click **Repair index** and confirm a follow-up `GET /v1/readiness` and `GET /v1/graph/stats` refresh automatically updates the index health badge.
  4. On a hosted session, click **Sign out** while watching DevTools Network tab — confirm `POST /api/auth/sign-out` is **not** followed by authenticated refetches to `/v1/memories`, `/v1/profile`, or `/v1/account`, and all private data immediately clears from the UI.
- **Done when**: All three targeted React Doctor diagnostics are cleared, double-submit creates only one write, `Repair index` refreshes readiness, `Sign out` causes zero post-logout tenant refetches, malformed `createdAt` never throws, and all checks pass.
