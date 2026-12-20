# 002 — Validate login href URLs and remove raw bearer tokens from localStorage and Query keys

- **Status**: DONE (feat/tanstack-start-ssr-routes)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Security
- **Rule**: react-doctor/only-export-components (secondary on `buildLoginHref` extraction) + Beyond the scan
- **Estimated scope**: 4–5 files (~110 lines changed + unit tests)

## Problem

Three client-side auth/credential weaknesses expose user sessions and tokens:

1. **Unvalidated `apiUrl` interpolated into `<a href={loginHref}>` (`apps/web/src/admin-components.tsx:765-787`)**:
   `buildLoginHref(apiUrl, redirectPath)` prefixes `${trimmed}/login` without checking the URL scheme or origin. Because `apiUrl` comes from `localStorage["openmemory:apiUrl"]` or user input in `LocalConnectionCollapsible` / `AdminWorkspace`, a value like `javascript:alert(1)//` produces `href="javascript:alert(1)///login"`, and an arbitrary third-party origin redirects the user to a phishing login page. Furthermore, exporting `buildLoginHref` from a component file triggers `react-doctor/only-export-components` at `apps/web/src/admin-components.tsx:765`.
2. **Raw bearer token persisted in `localStorage` (`apps/web/src/routes/index.tsx:218-221`) and embedded verbatim in TanStack Query keys (`apps/web/src/routes/index.tsx:320-325`)**:
   Storing the raw bearer token in `localStorage` persists long-lived credentials across tabs and browser restarts, making any XSS or shared-machine access fatal. Including raw `token` inside `identityScope` (line 324) exposes the plaintext secret in every TanStack Query cache key, React DevTools state trees, and any error/telemetry dump of query keys.
3. **`signOut()` does not clear the in-memory bearer token (`apps/web/src/routes/index.tsx:909-933`)**:
   Signing out clears session queries, but if a user entered a bearer token, `token` stays populated in state (and previously `localStorage`), continuing to send `Authorization: Bearer <token>` on subsequent requests.

Current code (verbatim):

```ts
// apps/web/src/admin-components.tsx:765-787 — current
export function buildLoginHref(apiUrl: string, redirectPath?: string) {
  const trimmed = cleanBaseUrl(apiUrl);
  const currentOrigin =
    typeof window !== "undefined" ? cleanBaseUrl(window.location.origin) : "";
  const base =
    !trimmed || (currentOrigin && trimmed === currentOrigin)
      ? "/login"
      : `${trimmed}/login`;
  if (
    !redirectPath ||
    !redirectPath.startsWith("/") ||
    /^\/[\\/]/.test(redirectPath) ||
    /[\r\n\t]/.test(redirectPath) ||
    redirectPath === "/"
  ) {
    return base;
  }
  return `${base}?redirect=${encodeURIComponent(redirectPath)}`;
}

function cleanBaseUrl(apiUrl: string) {
  return apiUrl.replace(/\/+$/, "");
}
```

```tsx
// apps/web/src/routes/index.tsx:218-221 — current
  const [token, setToken, hasLoadedToken] = useLocalStorage(
    "openmemory:token",
    "",
  );
```

```tsx
// apps/web/src/routes/index.tsx:289-290 — current
  const hasLoadedConnection =
    hasLoadedApiUrl && hasLoadedTenantId && hasLoadedToken;
```

```tsx
// apps/web/src/routes/index.tsx:320-325 — current
  const identityScope = JSON.stringify([
    apiBaseUrl,
    sessionUser?.id ?? null,
    usesLocalTenant ? tenantId : "session",
    token,
  ]);
```

```tsx
// apps/web/src/routes/index.tsx:909-933 — current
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

**User impact**: Prevents `javascript:` / open-redirect login links, prevents credential exfiltration from `localStorage` and TanStack Query DevTools/cache dumps, and guarantees `signOut()` leaves no lingering bearer credentials.

## Target

1. Move `buildLoginHref` (and `safeGitHubIssueUrl`) into `apps/web/src/connection-defaults.ts` (clearing `react-doctor/only-export-components` on `admin-components.tsx:38` and `765` per `react-doctor rules explain only-export-components`: *"Move non-component exports out of component files so Fast Refresh can preserve component state instead of full-reloading."*). Validate `apiUrl` strictly with `new URL(...)`: only allow `https:` or local loopback `http:` (`isLocalHostname`), reject credentials (`username`/`password`), non-empty paths/queries/hashes on base URLs, and fall back safely to `/login` when invalid or same-origin.
2. Keep `token` in React state only (`useState("")`), never writing it to `localStorage` (and defensively removing any legacy `localStorage.removeItem("openmemory:token")` on client boot).
3. Replace raw `token` in `identityScope` with a monotonically incremented `tokenRevision` counter (incremented whenever `setToken` is called, or a non-reversible fingerprint / `tokenPresent` + revision), so Query cache keys invalidate cleanly when the token changes without ever storing the plaintext secret in `queryKey`.
4. Clear `token` (and bump `tokenRevision`) in `signOut()` and `deleteAccountMutation.onSuccess`.

```ts
// apps/web/src/connection-defaults.ts — target additions
export function parseSafeApiOrigin(
  apiUrl: string,
  currentLocation?: Pick<Location, "origin">,
): string | null {
  const trimmed = apiUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  const isAllowedScheme =
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLocalHostname(parsed.hostname));
  if (!isAllowedScheme) {
    return null;
  }

  // Only allow bare origins (no path/query/hash injection into /login).
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return null;
  }

  const currentOrigin = currentLocation?.origin?.replace(/\/+$/, "") ?? "";
  if (currentOrigin && parsed.origin === currentOrigin) {
    return null;
  }

  return parsed.origin;
}

export function buildLoginHref(
  apiUrl: string,
  redirectPath?: string,
  currentLocation: Pick<Location, "origin"> | undefined = typeof window !==
  "undefined"
    ? window.location
    : undefined,
): string {
  const safeOrigin = parseSafeApiOrigin(apiUrl, currentLocation);
  const base = safeOrigin ? `${safeOrigin}/login` : "/login";

  if (
    !redirectPath ||
    !redirectPath.startsWith("/") ||
    /^\/[\\/]/.test(redirectPath) ||
    /[\r\n\t]/.test(redirectPath) ||
    redirectPath === "/"
  ) {
    return base;
  }
  return `${base}?redirect=${encodeURIComponent(redirectPath)}`;
}
```

```tsx
// apps/web/src/routes/index.tsx — target (in-memory token + opaque revision)
  const [token, setTokenState] = useState("");
  const [tokenRevision, setTokenRevision] = useState(0);
  const setToken = useCallback((nextToken: string) => {
    setTokenState(nextToken);
    setTokenRevision((revision) => revision + 1);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.removeItem("openmemory:token");
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
  }, []);
```

```tsx
// apps/web/src/routes/index.tsx:289-290 — target
  const hasLoadedConnection = hasLoadedApiUrl && hasLoadedTenantId;
```

```tsx
// apps/web/src/routes/index.tsx:320-325 — target
  const identityScope = JSON.stringify([
    apiBaseUrl,
    sessionUser?.id ?? null,
    usesLocalTenant ? tenantId : "session",
    token ? `bearer:${tokenRevision}` : "none",
  ]);
```

```tsx
// apps/web/src/routes/index.tsx:909-933 — target (token clearing on signOut)
  async function signOut() {
    try {
      await authMutation.mutateAsync({
        path: "/api/auth/sign-out",
        body: {},
      });
      setToken("");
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
(Also call `setToken("")` inside `deleteAccountMutation.onSuccess` at `apps/web/src/routes/index.tsx:769-773`.)

## Repo conventions to follow

- Follow `apps/web/src/connection-defaults.ts:31-46` (`isLocalApiUrl`, `isLocalHostname`) for URL parsing and fail-closed `try { new URL(...) } catch` guards.
- Follow `apps/web/src/admin-components.tsx:38-59` (`safeGitHubIssueUrl`) for strict URL validation (scheme, empty username/password, explicit allowlist).
- Imitate unit tests in `apps/web/src/connection-defaults.test.ts:67-76`.

## Steps

1. Move `safeGitHubIssueUrl` (from `apps/web/src/admin-components.tsx:38-59`) and the hardened `buildLoginHref` + `parseSafeApiOrigin` into `apps/web/src/connection-defaults.ts`.
2. Update imports in `apps/web/src/admin-components.tsx` (remove exported `safeGitHubIssueUrl` and `buildLoginHref`, import them from `./connection-defaults`), `apps/web/src/routes/index.tsx:78-85`, and `apps/web/src/connection-defaults.test.ts:2`.
3. In `apps/web/src/routes/index.tsx`:
   - Replace `useLocalStorage("openmemory:token", "")` (lines 218-221) with `useState("")` + `tokenRevision` + `setToken` callback and one-time cleanup `window.localStorage.removeItem("openmemory:token")`.
   - Update `hasLoadedConnection` (lines 289-290) to `hasLoadedApiUrl && hasLoadedTenantId`.
   - Replace raw `token` in `identityScope` (line 324) with `token ? \`bearer:${tokenRevision}\` : "none"`.
   - Call `setToken("")` in `signOut()` (line 915) and `deleteAccountMutation.onSuccess` (line 770).
   - Add `autoComplete="off"` on the bearer token `<Input>` in `LocalConnectionCollapsible` (`apps/web/src/routes/index.tsx:1965`) and `AdminWorkspace` (`apps/web/src/admin-components.tsx:493`).
4. Expand `apps/web/src/connection-defaults.test.ts` to test `buildLoginHref` against:
   - `javascript:alert(1)` -> `"/login"`
   - `data:text/html,foo` -> `"/login"`
   - `http://evil.example` (non-local HTTP) -> `"/login"`
   - `https://user:pass@api.example.com` (embedded credentials) -> `"/login"`
   - `https://api.example.com/nested?a=1` (non-origin path/query) -> `"/login"`
   - `http://127.0.0.1:54150` -> `"http://127.0.0.1:54150/login"`
   - `https://api.example.com` -> `"https://api.example.com/login"`
   - Same-origin `https://openmemory.biermancollective.com` -> `"/login"`
5. Re-read `git diff` and remove unrelated churn.

## Boundaries

- Do NOT alter the OAuth/Better Auth login endpoint behavior on `apps/api`.
- Do NOT break local development mode (`http://127.0.0.1:54150` / `http://localhost:*` / `http://[::1]:*`).
- Do NOT add dependencies.
- STOP if `apps/web/src/admin-components.tsx` or `apps/web/src/routes/index.tsx` has drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` clears both `react-doctor/only-export-components` diagnostics in `apps/web/src/admin-components.tsx` (lines 38 and 765) and score does not regress.
  - `bun run --cwd apps/web test` passes (all new `buildLoginHref` & `safeGitHubIssueUrl` tests green).
  - `bun run verify` and `bun run format:check` pass.
- **Behavior check**:
  1. In **Settings → Runtime**, enter `javascript:alert(1)` in **API URL** and inspect the **Sign in** link `href` in DevTools Elements — confirm it is `/login` (never `javascript:...`).
  2. Enter a test bearer token in **Settings → Runtime → Bearer token**, then open DevTools Application → Local Storage — confirm `openmemory:token` is **not** written.
  3. Inspect TanStack Query keys (via React DevTools on `Home` / `QueryClient` cache) — confirm the plaintext token string does **not** appear in any `queryKey`.
  4. Click **Sign out** and confirm the bearer token input clears to `""` and subsequent requests omit `Authorization: Bearer ...`.
- **Done when**: All malicious `apiUrl` inputs fall back to `/login`, `openmemory:token` is absent from `localStorage` and Query keys, `signOut()` clears the token, `only-export-components` warnings in `admin-components.tsx` are cleared, and all checks pass.
