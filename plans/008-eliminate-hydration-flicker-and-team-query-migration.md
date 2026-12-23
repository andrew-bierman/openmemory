# 008 — Eliminate SSR hydration flicker, migrate TeamPanel to TanStack Query, and adopt TanStack Form

- **Status**: PARTIAL (hydration/storage fixes and some TanStack Forms shipped; TeamPanel/TeamDetails Query migration, remaining forms, and Memory Lab effect/timer fixes remaining)
- **Commit**: fb0f060
- **Severity**: MEDIUM
- **Category**: Bugs & correctness
- **Rule**: react-doctor/no-unguarded-browser-global-in-render-or-hook-init, react-doctor/rendering-hydration-no-flicker, react-doctor/no-initialize-state, react-doctor/prefer-use-effect-event, react-doctor/no-adjust-state-on-prop-change, react-doctor/no-giant-component
- **Estimated scope**: 6–8 files (`apps/web/package.json`, `apps/web/src/client-storage.ts`, `apps/web/src/routes/index.tsx`, `apps/web/src/memory-lab-store.tsx`, `apps/web/src/memory-lab.tsx`, `apps/web/src/team-components.tsx`; ~350 lines changed)

## Problem

Six related SSR/state-management defects cause hydration errors, first-paint flicker, broken form clearing, and fragile manual async fetching:

1. **Two React Doctor ERRORS: unguarded `window.location` in render (`apps/web/src/routes/index.tsx:316-318`)** — `react-doctor/no-unguarded-browser-global-in-render-or-hook-init` (severity: **error**):
   Even behind `hasMounted`, React Doctor flags direct `window.location` reads during render, and `hasMounted` itself forces a double render on every load.
2. **Hydration flicker and mount-effect state initialization (`apps/web/src/routes/index.tsx:212-242, 489-491, 3301-3329`, `apps/web/src/memory-lab-store.tsx:16-49`)** — `react-doctor/rendering-hydration-no-flicker` and `react-doctor/no-initialize-state`:
   `useHasMounted()`, `useLocalStorage()`, `hasLoadedApiUrl`, `activityNow`, and `useMemoryLabConfig()` all initialize to placeholder defaults and flip inside mount `useEffect`s after first paint, causing visible state flashes and extra render passes.
3. **Manual fetch + `epoch`/`mounted` refs in `TeamPanel` / `TeamDetails` (`apps/web/src/team-components.tsx:19-564`)** — `react-doctor/prefer-use-effect-event` (`line 246`), `react-doctor/no-giant-component` (`line 155`):
   `TeamPanel` and `TeamDetails` bypass TanStack Query completely, hand-rolling `epoch` refs, `mounted` refs, manual `window.addEventListener("focus", ...)` re-subscriptions whenever `refresh` changes, and 400+ lines of imperative state inside `TeamDetails`.
4. **Cleared-input snap-back bug & 12+ manual forms (`apps/web/src/routes/index.tsx:482-487, 1842, 1854-1858`)**:
   Passing `profileName={profileName || account?.user.name || ""}` and `workspaceName={workspaceName || account?.workspace.name || ...}` causes the input to snap back to the original server name the instant the user deletes the last character! Across `routes/index.tsx`, `admin-components.tsx`, and `team-components.tsx`, 12+ forms hand-roll controlled `useState` + `onSubmit` validation without a shared form library.
5. **`MemoryLabPanel` timer leak, prop-sync effect, and eager JSON serialization (`apps/web/src/memory-lab.tsx:81-162`)** — `react-doctor/no-adjust-state-on-prop-change` (`line 100`):
   - `window.setTimeout(() => setCopied(false), 1800)` (`line 154`) is never cleared on unmount or repeat click.
   - `useEffect(() => { setJsonDraft(serializeMemoryLabConfig(config)); }, [config])` (`lines 95-97`) runs `JSON.stringify` on every slider drag even while the JSON collapsible (`jsonOpen`) is closed.
   - `useEffect` at `lines 99-111` adjusts `defaultTagsDraft` after `canonicalTagsKey` changes (`no-adjust-state-on-prop-change`).

Current code (verbatim):

```tsx
// apps/web/src/routes/index.tsx:316-318 — current (2 React Doctor ERRORS)
  const currentRedirectPath = hasMounted
    ? `${window.location.pathname}${window.location.search}`
    : "/";
```

```tsx
// apps/web/src/routes/index.tsx:482-491 — current
  useEffect(() => {
    const nextName = account?.user.name ?? sessionUser?.name ?? "";
    if (nextName && !profileName) {
      setProfileName(nextName);
    }
  }, [account?.user.name, profileName, sessionUser?.name]);

  useEffect(() => {
    setActivityNow(new Date());
  }, []);
```

```tsx
// apps/web/src/routes/index.tsx:1842 & 1854-1858 — current (cleared-input bug)
              profileName={profileName || account?.user.name || ""}
...
              workspaceName={
                workspaceName ||
                account?.workspace.name ||
                (usesLocalTenant ? "Local workspace" : "")
              }
```

```tsx
// apps/web/src/routes/index.tsx:3301-3329 — current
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
```

```tsx
// apps/web/src/memory-lab-store.tsx:16-34 — current
export function useMemoryLabConfig() {
  const [config, setConfig] = useState<MemoryLabConfig>(
    DEFAULT_MEMORY_LAB_CONFIG,
  );
  const [hasLoaded, setHasLoaded] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MEMORY_LAB_STORAGE_KEY);
      if (stored) {
        const parsed = parseMemoryLabConfig(JSON.parse(stored));
        setConfig(parsed);
      }
    } catch {
      setConfig(DEFAULT_MEMORY_LAB_CONFIG);
    } finally {
      setHasLoaded(true);
    }
  }, []);
```

```tsx
// apps/web/src/team-components.tsx:232-246 — current
  useEffect(() => {
    // Keep an invitation in this membership's view while rechecking access,
    // but hide shared results immediately until fresh authorization returns.
    const onFocus = () => {
      void refresh(activeQuery).catch((error) => {
        if (!mounted.current) return;
        setInvitation(null);
        setPage(emptyPage);
        setMembers([]);
        setError(message(error));
      });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [activeQuery, refresh]);
```

```tsx
// apps/web/src/memory-lab.tsx:95-111 & 145-162 — current
  useEffect(() => {
    setJsonDraft(serializeMemoryLabConfig(config));
  }, [config]);

  useEffect(() => {
    setDefaultTagsDraft((current) => {
      const normalizedCurrent = current
        .split(",")
        .map((tag) => tag.trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, 20)
        .join(", ");
      return normalizedCurrent === canonicalTagsKey
        ? current
        : canonicalTagsKey;
    });
  }, [canonicalTagsKey]);
...
  const handleCopyJson = async () => {
    const serialized = serializeMemoryLabConfig(config);
    try {
      await navigator.clipboard.writeText(serialized);
      setCopied(true);
      setJsonStatus({
        tone: "good",
        message: "Copied JSON config to clipboard.",
      });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
```

**Canonical React Doctor guidance** (`bunx react-doctor@latest rules explain`):
- `no-unguarded-browser-global-in-render-or-hook-init`: *"Move browser-only reads into an effect or event, guard them behind a client-only render path, or use useSyncExternalStore with a stable server snapshot."*
- `rendering-hydration-no-flicker`: *"Initialize state from a render-safe value before the first paint, or read external mutable values with `useSyncExternalStore`."*
- `no-initialize-state`: *"Pass the initial value directly to useState() instead of setting it from a mount-only effect. For SSR hydration, prefer useSyncExternalStore()."*
- `prefer-use-effect-event`: *"Wrap the callback with `useEffectEvent(callback)` (React 19.2+) and call it inside the sub-handler. An Effect Event always sees the latest props and state but isn't a dependency, so the effect won't re-subscribe every time the parent redraws."*
- `no-adjust-state-on-prop-change`: *"Remove the adjustment effect by deriving values during render, resetting the component with a key, or updating related state in the event that changes the prop."*

## Target

### 1. Replace `window.location` with TanStack Router `useLocation()`

```tsx
// apps/web/src/routes/index.tsx (or _workspace.tsx) — target
import { useLocation } from "@tanstack/react-router";
...
  const location = useLocation();
  const currentRedirectPath = `${location.pathname}${location.searchStr}`;
```

### 2. SSR-safe `useSyncExternalStore` storage hooks (`apps/web/src/client-storage.ts`)

```ts
// apps/web/src/client-storage.ts — target
import { useCallback, useSyncExternalStore } from "react";

const STORAGE_EVENT = "openmemory:storage";
const emptySubscribe = () => () => {};

export function useIsHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

function subscribeStorage(onStoreChange: () => void) {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handler = () => onStoreChange();
  window.addEventListener("storage", handler);
  window.addEventListener(STORAGE_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(STORAGE_EVENT, handler);
  };
}

export function readStorageRaw(key: string): string | null {
  try {
    return typeof window !== "undefined"
      ? window.localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

export function writeStorageRaw(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(key, value);
      window.dispatchEvent(new Event(STORAGE_EVENT));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function useLocalStorageValue(
  key: string,
  fallbackValue: string,
): readonly [string, (nextValue: string) => void, boolean] {
  const isHydrated = useIsHydrated();
  const value = useSyncExternalStore(
    subscribeStorage,
    () => readStorageRaw(key) ?? fallbackValue,
    () => fallbackValue,
  );
  const setValue = useCallback(
    (nextValue: string) => writeStorageRaw(key, nextValue),
    [key],
  );
  return [value, setValue, isHydrated] as const;
}
```

Use `useIsHydrated()` in place of `useHasMounted()`, use `useLocalStorageValue` for `openmemory:tenantId` and `openmemory:apiUrl` (resolved against `window.location` in the client snapshot with `""` server snapshot), compute `activityNow` via `useSyncExternalStore(emptySubscribe, () => TODAY_CLIENT_DATE, () => INITIAL_ACTIVITY_NOW)` (caching `TODAY_CLIENT_DATE` at module level or by UTC day key so the snapshot reference is stable!), and back `useMemoryLabConfig` in `apps/web/src/memory-lab-store.tsx` with `useSyncExternalStore` over the serialized JSON snapshot (memoizing parsed `MemoryLabConfig` by raw string so `getSnapshot` returns a referentially stable object!).

### 3. Migrate `TeamPanel` & `TeamDetails` to TanStack Query + `useEffectEvent` + split components

In `apps/web/src/team-components.tsx`:
- Replace manual `useState<TeamWorkspace[]>` + `epoch` ref + `window.addEventListener("focus")` in `TeamPanel` with:
  - `workspacesQuery = useQuery({ queryKey: ["openmemory", "teams", userId], queryFn: () => api.listWorkspaces(), refetchOnWindowFocus: true })`
  - `acceptInvitationMutation = useMutation({ mutationFn: ..., onSuccess: () => queryClient.invalidateQueries({ queryKey: ["openmemory", "teams", userId] }) })`
- Split `TeamDetails` (408 lines) into focused subcomponents (`TeamMembersSection`, `TeamInviteSection`, `TeamShareMemorySection`, `TeamSharedMemoriesList`, `TeamDangerZone`) so no component exceeds 200 lines.
- Replace manual `members` / `page` / `epoch` / `mounted` state in `TeamDetails` with:
  - `membersQuery = useQuery({ queryKey: ["openmemory", "team-members", team.id], queryFn: () => api.listTeamMembers(team.id), refetchOnWindowFocus: true })`
  - `sharedMemoriesQuery = useQuery({ queryKey: ["openmemory", "team-shared", team.id, activeQuery, cursor], queryFn: ..., refetchOnWindowFocus: true, gcTime: 0 })`
  - If a custom focus handler is still needed to immediately hide stale shared results before fresh authorization completes (`apps/web/e2e/team-sharing.spec.ts` checks revocation on focus!), wrap the handler callback in React 19.2's `useEffectEvent`:

```tsx
// apps/web/src/team-components.tsx — target useEffectEvent for authorization-recheck on focus
  const handleWindowFocus = useEffectEvent(() => {
    queryClient.removeQueries({
      queryKey: ["openmemory", "team-shared", team.id],
    });
    void queryClient.invalidateQueries({
      queryKey: ["openmemory", "team-members", team.id],
    });
    void queryClient.invalidateQueries({
      queryKey: ["openmemory", "team-shared", team.id],
    });
  });

  useEffect(() => {
    window.addEventListener("focus", handleWindowFocus);
    return () => window.removeEventListener("focus", handleWindowFocus);
  }, []);
```

### 4. Adopt `@tanstack/react-form` and fix cleared-input snap-back bug

Install `@tanstack/react-form` in `apps/web` (consistent with the existing TanStack Start/Router/Query/Table stack) and migrate:
- **User profile form** & **Personal workspace rename form** (`admin-components.tsx`): initialize `defaultValues: { name: account?.user.name ?? "" }` keyed by `account?.user.id` / `account?.workspace.id`. Clearing the field keeps `field.state.value === ""` and disables Submit via `!field.state.value.trim()` instead of snapping back via `profileName || account?.user.name`.
- **Remember**, **Ingest**, **OAuth Client Registration**, **Delete Account**, **Graph Import Preview**, and **Team forms** (Accept Invitation, Invite Teammate, Share Memory, Delete Team): use `useForm({ defaultValues, onSubmit })` with typed field validation and `form.Subscribe` for `canSubmit` / `isSubmitting` (which also reinforces double-submit protection!).

### 5. `MemoryLabPanel` polish (`apps/web/src/memory-lab.tsx`)

```tsx
// apps/web/src/memory-lab.tsx — target: ref-cleaned copy timer, lazy JSON draft, no prop-sync effect
  const copyTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  // Only maintain custom JSON draft when the JSON collapsible is open:
  const [jsonDraftOverride, setJsonDraftOverride] = useState<string | null>(
    null,
  );
  const serializedConfig = useMemo(
    () => (jsonOpen ? serializeMemoryLabConfig(config) : ""),
    [config, jsonOpen],
  );
  const jsonDraft = jsonDraftOverride ?? serializedConfig;

  // Reset tags draft directly when preset/reset/import runs instead of useEffect:
  const [defaultTagsDraft, setDefaultTagsDraft] = useState(() =>
    config.capture.defaultTags.join(", "),
  );
  const handleSelectPreset = (presetId: NamedMemoryLabPresetId) => {
    onSelectPreset(presetId);
    setDefaultTagsDraft(
      MEMORY_LAB_PRESETS[presetId].config.capture.defaultTags.join(", "),
    );
    setJsonDraftOverride(null);
  };
  const handleReset = () => {
    onReset();
    setDefaultTagsDraft(
      MEMORY_LAB_PRESETS.balanced.config.capture.defaultTags.join(", "),
    );
    setJsonDraftOverride(null);
  };
```

Inside `handleCopyJson`:
```tsx
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
```

## Repo conventions to follow

- Follow `apps/web/src/query-provider.tsx:1-21` and `apps/web/src/routes/index.tsx:355-426` for TanStack Query key prefixes (`["openmemory", ...]`).
- Keep `apps/web/src/memory-lab-store.tsx` exporting only components or split `useMemoryLabConfig` into `apps/web/src/memory-lab-config.ts` so `only-export-components` stays clean.
- Preserve exact form IDs (`#profile-name`, `#workspace-name`, `#delete-email`, `#delete-tenant`, `#team-selector`, `#accept-invitation`, `#accept-token`, `#team-member-email`, `#share-memory`, `#shared-search`, `#delete-team-name`) tested by `apps/web/e2e/team-sharing.spec.ts` and `apps/web/e2e/dashboard.spec.ts`.

## Steps

1. Install `@tanstack/react-form` in `apps/web` (`bun add --cwd apps/web @tanstack/react-form`).
2. Create `apps/web/src/client-storage.ts` with `useIsHydrated`, `readStorageRaw`, `writeStorageRaw`, and `useLocalStorageValue` built on `useSyncExternalStore`. Add unit tests in `apps/web/src/client-storage.test.ts`.
3. Update `apps/web/src/routes/index.tsx` (or extracted route files if Plan 003 landed first):
   - Replace `window.location.pathname + window.location.search` (`line 317`) with `useLocation()`.
   - Replace `useHasMounted`, `useLocalStorage`, `hasLoadedApiUrl` effect, and `activityNow` mount effect with `useSyncExternalStore` equivalents from `apps/web/src/client-storage.ts`.
   - Remove the `profileName` sync `useEffect` (`lines 482-487`) and the `profileName || account?.user.name` / `workspaceName || account?.workspace.name` fallbacks (`lines 1842, 1854-1858`).
4. Update `apps/web/src/memory-lab-store.tsx`:
   - Refactor `useMemoryLabConfig` to read/write via `useSyncExternalStore` over `MEMORY_LAB_STORAGE_KEY` with a referentially cached snapshot (eliminating `hasLoaded` mount effect at line 32).
5. Update `apps/web/src/memory-lab.tsx`:
   - Add `copyTimerRef` + unmount cleanup for the 1800ms copy timeout.
   - Replace eager `useEffect` JSON serialization with lazy `useMemo` gated on `jsonOpen` + `jsonDraftOverride`.
   - Remove the `useEffect` at lines 99-111 (`no-adjust-state-on-prop-change`) and update `defaultTagsDraft` inside `handleSelectPreset`, `handleReset`, and `handleApplyJson`.
6. Refactor `apps/web/src/team-components.tsx`:
   - Migrate `TeamPanel` and `TeamDetails` queries/mutations to TanStack Query (`useQuery` / `useMutation`).
   - Use `useEffectEvent` for the focus authorization-recheck listener (clearing `prefer-use-effect-event` at line 246).
   - Split `TeamDetails` into `<200`-line subcomponents (clearing `no-giant-component` at line 155).
7. Migrate manual forms in `admin-components.tsx`, `routes/index.tsx` (or feature modules), and `team-components.tsx` to `@tanstack/react-form`, verifying clearing any input stays empty and disables submit without snapping back.
8. Re-read `git diff` and remove unrelated churn.

## Boundaries

- Only dependency allowed: `@tanstack/react-form` in `apps/web`.
- Do NOT break team revocation-on-focus behavior verified by `apps/web/e2e/team-sharing.spec.ts` (revoked members must immediately stop seeing shared memories on window focus).
- Do NOT break SSR hydration — every `useSyncExternalStore` hook MUST provide a referentially stable `getServerSnapshot` that never touches `window` or `localStorage`.
- STOP if the cited lines in `apps/web/src/routes/index.tsx`, `apps/web/src/team-components.tsx`, `apps/web/src/memory-lab-store.tsx`, or `apps/web/src/memory-lab.tsx` have drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears:
    - Both `react-doctor/no-unguarded-browser-global-in-render-or-hook-init` **errors** (`routes/index.tsx:317:10`, `317:37`) — bringing total React Doctor error count to **0**.
    - `react-doctor/rendering-hydration-no-flicker` (`routes/index.tsx:489, 3324`).
    - `react-doctor/no-initialize-state` (`routes/index.tsx:241, 3325`, `memory-lab-store.tsx:32`).
    - `react-doctor/prefer-use-effect-event` (`team-components.tsx:246`).
    - `react-doctor/no-giant-component` (`team-components.tsx:155`).
    - `react-doctor/no-adjust-state-on-prop-change` (`memory-lab.tsx:100`).
    - Overall score rises substantially and never regresses.
  - `bun run build`, `bun run verify`, and `bun run format:check` pass.
  - `bun run test:e2e:local` passes (especially `apps/web/e2e/team-sharing.spec.ts`, `apps/web/e2e/brain-and-lab.spec.ts`, `apps/web/e2e/dashboard.spec.ts`).
- **Behavior check**:
  1. Hard-reload `/` and `/lab` with React DevTools Console open: confirm zero hydration mismatch warnings and zero post-paint flash of wrong Memory Lab preset or local connection state.
  2. In **Settings → User profile** and **Personal workspace name**, select all text and press `Backspace`: confirm the input stays empty (does not snap back to the old name) and the Save button becomes disabled until non-empty text is entered.
  3. In **Memory Lab**, drag the **Semantic vector weight** slider while the JSON collapsible is closed: confirm smooth dragging without repeated `JSON.stringify` work; open the JSON collapsible and confirm it displays the latest config; click **Copy JSON** and quickly navigate away before 1.8s — confirm zero React unmount warnings.
  4. In **Settings → Teams and shared memories**, switch teams, invite/accept/share/search/revoke, and blur/refocus the browser window: confirm fresh queries fire and revoked access clears shared memories immediately.
- **Done when**: React Doctor reports **0 errors**, all listed warnings in `routes/index.tsx`, `memory-lab-store.tsx`, `memory-lab.tsx`, and `team-components.tsx` are cleared, cleared inputs no longer snap back, and all verification checks pass.
