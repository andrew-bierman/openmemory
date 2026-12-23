# OpenMemory `/improve-react` Execution Plans

Generated from React Doctor baseline scan + manual 5-category React audit at commit `fb0f060`.

- **Baseline React Doctor score (`apps/web`)**: `49` (`Critical`) — `2` errors, `43` warnings across `9` files.
- **After plans 002–005 (TanStack Start SSR + file routes)**: `apps/web` React Doctor score `67`, `0` errors, `19` warnings; ratchet tightened to match.
- **Baseline React Doctor score (`packages/ui`)**: `94` (`Great`) — `2` warnings (`only-export-components` on `badge.tsx` and `button.tsx`).

## Plan Index & Recommended Execution Order

Execute in numeric order. Security fixes (`001`–`002`) land first with minimal blast radius; correctness/perf/a11y plans (`004`–`007`) can land either before or after the TanStack Start SSR route split (`003`), though landing `001` → `002` → `004` → `005` → `006` → `007` → `003` → `008` avoids rebasing line-targeted fixes against the big `routes/index.tsx` split (alternatively, execute `003` right after `002` and map `004`/`005`/`007`/`008` edits into the newly extracted feature modules).

| # | Plan | Severity | Category | Primary Rules Cleared | Depends On | Status |
| - | ---- | -------- | -------- | --------------------- | ---------- | ------ |
| 001 | [001-escape-brain-tooltip-xss-and-csp.md](./001-escape-brain-tooltip-xss-and-csp.md) | **HIGH (P0)** | Security | Beyond the scan (Stored XSS in 2D/3D tooltips + CSP hardening) | None | PARTIAL |
| 002 | [002-validate-login-href-and-token-storage.md](./002-validate-login-href-and-token-storage.md) | **HIGH** | Security | `only-export-components` (`admin-components.tsx`) + Beyond the scan (URL scheme/origin validation, remove token from `localStorage` & Query keys) | None | DONE |
| 003 | [003-real-tanstack-start-ssr-and-file-routes.md](./003-real-tanstack-start-ssr-and-file-routes.md) | **HIGH** | Maintainability & architecture | `no-giant-component`, `no-high-complexity-react-function`, `prefer-dynamic-import` + real TanStack Start SSR, error boundaries, `AbortSignal` | `001`, `002` | DONE |
| 004 | [004-fix-mutation-reentry-invalidation-and-signout.md](./004-fix-mutation-reentry-invalidation-and-signout.md) | **HIGH** | Bugs & correctness | `no-async-event-handler-without-reentry-guard` (×2), `query-mutation-missing-invalidation` + race-free `signOut`, guarded storage, safe `Date` | `002` (keeps token clear in `signOut`) | DONE |
| 005 | [005-stabilize-home-memos-and-table-perf.md](./005-stabilize-home-memos-and-table-perf.md) | **HIGH** | Performance | `exhaustive-deps` (×4) + stable table callbacks + deferred/indexed table search | None | DONE |
| 006 | [006-decouple-brain-graph-selection-and-hover.md](./006-decouple-brain-graph-selection-and-hover.md) | **HIGH** | Performance | `no-effect-chain`, `only-export-components` (×3), `no-locale-format-in-render` + decouple selection from simulation topology + paginate node list | `001` (keeps escaped tooltips) | PARTIAL |
| 007 | [007-fix-table-tooltips-and-keyboard-a11y.md](./007-fix-table-tooltips-and-keyboard-a11y.md) | **HIGH** | Accessibility | Beyond the scan (`aria-sort`, row-contextual labels, Radix `<Tooltip>`, skip link, live regions, `:focus-visible`, `>=24px` `<Switch>`, reduced motion) | None | PARTIAL |
| 008 | [008-eliminate-hydration-flicker-and-team-query-migration.md](./008-eliminate-hydration-flicker-and-team-query-migration.md) | **MEDIUM** | Bugs & correctness | `no-unguarded-browser-global-in-render-or-hook-init` (×2 **errors**), `rendering-hydration-no-flicker` (×2), `no-initialize-state` (×3), `prefer-use-effect-event`, `no-adjust-state-on-prop-change`, `no-giant-component` (`TeamDetails`) + TanStack Form | `003` (recommended, or standalone on `routes/index.tsx`) | PARTIAL |

## Dependency Notes

- **Fast-track path (zero merge conflicts on `routes/index.tsx`)**:
  1. Land `001` + `002` (P0/P1 Security) immediately.
  2. Land `004` + `005` + `006` + `007` (bugs, perf, graph stability, a11y) while `routes/index.tsx` still matches commit `fb0f060` line-for-line.
  3. Land `003` (TanStack Start SSR & file-based routes refactor) on top of the clean, bug-free logic.
  4. Land `008` (hydration/storage `useSyncExternalStore`, `useLocation()`, `TeamPanel` Query migration, TanStack Form) as the final polish pass.
- **Alternative architecture-first path**:
  1. Land `001` + `002`.
  2. Land `003` (extracts `routes/_workspace.tsx` and feature modules).
  3. Reconcile (`improve-react reconcile`) and execute `004`–`008` against the extracted feature modules.

## Verification Baseline

Every plan requires:
- `npx react-doctor@latest --scope changed` — targeted diagnostics cleared, score does not regress.
- `bun run verify` and `bun run format:check` — typecheck, unit tests, repo checks, and formatting green.
- `bun run build` — Vite + TanStack Start build and `web:bundle:check` green.
- Plan-specific **Behavior check** (and React DevTools Profiler + "Highlight updates" check for `003`, `005`, and `006`).
