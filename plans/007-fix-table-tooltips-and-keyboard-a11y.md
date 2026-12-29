# 007 — Fix table ARIA semantics, keyboard-accessible tooltips, focus rings, touch targets, and reduced motion

- **Status**: DONE (aria-sort, Radix tooltips/help icons, polite live regions, the skip link, row-contextual action labels, the 24px switch target, themed focus outlines and reduced-motion support all shipped)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Accessibility
- **Rule**: Beyond the scan
- **Estimated scope**: 7 files (`packages/ui/package.json`, `packages/ui/src/components/tooltip.tsx`, `packages/ui/src/components/switch.tsx`, `packages/ui/src/index.ts`, `apps/web/src/dashboard-components.tsx`, `apps/web/src/routes/index.tsx`, `apps/web/src/admin-components.tsx`, `apps/web/src/memory-lab.tsx`, `apps/web/src/styles/app.css`; ~180 lines changed)

## Problem

Keyboard-only, screen-reader, low-vision, and motion-sensitive users encounter seven verified WCAG 2.1/2.2 AA barriers across the primary workspace:

1. **Missing `aria-sort` and ambiguous row action labels in `MemoryDataTable` (`apps/web/src/dashboard-components.tsx:133-155, 245-263`)**:
   - Sortable `<TableHead>` cells show visual `↑`/`↓` arrows without `aria-sort="ascending" | "descending" | "none"` on the `<th>`, and without `aria-hidden="true"` on the arrow glyphs.
   - Every row renders identical `"Inspect"` and `"Forget"` buttons with no row context, so screen reader users navigating by buttons hear `"Inspect, Forget, Inspect, Forget, ..."` with no indication of which memory will be permanently forgotten.
2. **Mouse-only `<span title>` help icons (`apps/web/src/routes/index.tsx:1371-1377`, `apps/web/src/admin-components.tsx:387-393, 632-638`)**:
   - Three `<HelpCircle>` icons are wrapped in non-focusable `<span title="...">` elements. Keyboard and touch users can never reach or read the reset-time or permanent-deletion explanations.
   - Worse, `apps/web/src/admin-components.tsx:632-638` sits **inside** a `<button>` (`CollapsibleTrigger`), where an interactive tooltip trigger would create invalid nested buttons unless placed beside it.
3. **No skip-to-main-content link (`apps/web/src/routes/index.tsx:1098, 1392`)**:
   Keyboard users must tab through the entire sidebar navigation, collapse button, account card, preset selector, Remember button, and Refresh button before reaching `<main>`.
4. **Silent status announcements (`apps/web/src/routes/index.tsx:1692-1702`, `apps/web/src/admin-components.tsx:702-708`, `apps/web/src/memory-lab.tsx:879-889`, `apps/web/src/dashboard-components.tsx:215-217`)**:
   Async feedback (`lastExport`, `lastIndexRepair`, `lastAccountDeletion`, `jsonStatus`, and filtered row counts) renders in plain `<span>` elements without `role="status"` / `aria-live="polite"`.
5. **Inconsistent `:focus-visible` indicators (`apps/web/src/styles/app.css:87-93`)**:
   Base CSS only defines `:focus-visible` rings for `input`, `select`, `textarea`, and `.table-sort-button` — leaving `.table-memory-button`, `.graph-node-card`, `.lab-preset-card`, `.lab-type-pill`, `.brain-segmented button`, and links without a guaranteed visible focus ring.
6. **Undersized `<Switch>` target (`packages/ui/src/components/switch.tsx:20`)**:
   `h-5 w-9` is `20px` tall, below WCAG 2.2 SC 2.5.8 minimum `24×24px` target size.
7. **No `@media (prefers-reduced-motion: reduce)` support (`apps/web/src/styles/app.css`)**:
   Sidebar width transitions, `.memory:hover` transforms, chevron rotations, and `animate-pulse` skeletons ignore the user's OS reduced-motion preference.

Current code (verbatim):

```tsx
// apps/web/src/dashboard-components.tsx:133-154 — current
        cell: ({ row }) => (
          <div className="table-actions">
            <Button
              onClick={() => void onInspect(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Eye aria-hidden="true" />
              Inspect
            </Button>
            <Button
              onClick={() => void onForget(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Trash2 aria-hidden="true" />
              Forget
            </Button>
          </div>
        ),
```

```tsx
// apps/web/src/dashboard-components.tsx:245-263 — current
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder ? null : (
                      <button
                        className="table-sort-button"
                        disabled={!header.column.getCanSort()}
                        onClick={header.column.getToggleSortingHandler()}
                        type="button"
                      >
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                        {header.column.getIsSorted() === "asc" ? " ↑" : null}
                        {header.column.getIsSorted() === "desc" ? " ↓" : null}
                      </button>
                    )}
                  </TableHead>
                ))}
```

```tsx
// apps/web/src/routes/index.tsx:1371-1377 — current
              <span
                aria-label="Daily counters reset at midnight UTC"
                className="inline-flex text-zinc-500"
                title="Daily counters reset at midnight UTC"
              >
                <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
              </span>
```

```tsx
// apps/web/src/admin-components.tsx:387-393 — current
                <span
                  aria-label={`Next reset at ${formatIsoText(usage.resetsAt)}`}
                  className="inline-flex text-zinc-500"
                  title={`Next reset at ${formatIsoText(usage.resetsAt)}`}
                >
                  <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
```

```tsx
// packages/ui/src/components/switch.tsx:19-43 — current
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 focus-visible:ring-offset-white disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-zinc-950" : "bg-zinc-200",
        className,
      )}
...
      <span
        className={cn(
          "pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm ring-0 transition-transform",
          checked ? "translate-x-4" : "translate-x-0",
        )}
      />
```

```css
/* apps/web/src/styles/app.css:87-93 — current */
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible,
  .table-sort-button:focus-visible {
    outline: none;
    box-shadow: 0 0 0 3px var(--ring);
  }
```

## Target

1. **Table `aria-sort` + row-contextual labels (`apps/web/src/dashboard-components.tsx`)**:

```tsx
// apps/web/src/dashboard-components.tsx:133-155 — target
        cell: ({ row }) => {
          const snippet = row.original.content
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 48);
          return (
            <div className="table-actions">
              <Button
                aria-label={`Inspect memory: ${snippet}`}
                onClick={() => void onInspect(row.original.id)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Eye aria-hidden="true" />
                Inspect
              </Button>
              <Button
                aria-label={`Forget memory: ${snippet}`}
                onClick={() => void onForget(row.original.id)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Trash2 aria-hidden="true" />
                Forget
              </Button>
            </div>
          );
        },
```

```tsx
// apps/web/src/dashboard-components.tsx:245-265 — target
                {headerGroup.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  return (
                    <TableHead
                      aria-sort={
                        canSort
                          ? sorted === "asc"
                            ? "ascending"
                            : sorted === "desc"
                              ? "descending"
                              : "none"
                          : undefined
                      }
                      key={header.id}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          className="table-sort-button"
                          onClick={header.column.getToggleSortingHandler()}
                          type="button"
                        >
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                          {sorted === "asc" ? (
                            <span aria-hidden="true"> ↑</span>
                          ) : null}
                          {sorted === "desc" ? (
                            <span aria-hidden="true"> ↓</span>
                          ) : null}
                        </button>
                      ) : (
                        flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )
                      )}
                    </TableHead>
                  );
                })}
```

2. **Radix `<Tooltip>` primitive in `@openmemory/ui`**:
   Add `@radix-ui/react-tooltip` to `packages/ui/package.json` (matching existing `@radix-ui/react-dialog`, `@radix-ui/react-collapsible`, `@radix-ui/react-tabs`), create `packages/ui/src/components/tooltip.tsx` exporting `TooltipProvider`, `Tooltip`, `TooltipTrigger`, `TooltipContent`, and re-export from `packages/ui/src/index.ts`. Wrap `<RootDocument>` (in `apps/web/src/routes/__root.tsx`) in `<TooltipProvider delayDuration={200}>`. Replace all 3 `<span title>` help icons with a focusable `<button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-zinc-500 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950" aria-label="...">` wrapped in `<TooltipTrigger asChild>`. For `Delete account` (`apps/web/src/admin-components.tsx:619-649`), place the `<Tooltip>` trigger button in a flex header row *alongside* `<CollapsibleTrigger>` (never nested inside a `<button>`!).
3. **Skip link & `<main>` landmark (`apps/web/src/routes/index.tsx:1098, 1392`)**:

```tsx
// First child of top-level layout div in apps/web/src/routes/index.tsx (or _workspace.tsx):
<a
  className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-zinc-950 focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-white focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
  href="#main-content"
>
  Skip to main content
</a>
...
<main
  className="mx-auto flex w-full max-w-[1440px] min-w-0 flex-col gap-4 px-3 pt-4 pb-8 sm:px-6 sm:pt-5"
  id="main-content"
  tabIndex={-1}
>
```

4. **Polite live status regions**:
   - Add `aria-live="polite" role="status"` to the table row count (`apps/web/src/dashboard-components.tsx:215`), export/repair status wrapper (`apps/web/src/routes/index.tsx:1692-1702`), account deletion status (`apps/web/src/admin-components.tsx:702-708`), and Memory Lab JSON status (`apps/web/src/memory-lab.tsx:879-889`, using `role="alert"` when `jsonStatus.tone === "error"` and `role="status" aria-live="polite"` when `"good"`).
5. **WCAG 2.2 `>= 24px` `<Switch>` (`packages/ui/src/components/switch.tsx`)**:

```tsx
// packages/ui/src/components/switch.tsx:19-43 — target
      className={cn(
        "peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 focus-visible:ring-offset-white disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-zinc-950" : "bg-zinc-200",
        className,
      )}
...
      <span
        className={cn(
          "pointer-events-none block h-5 w-5 rounded-full bg-white shadow-sm ring-0 transition-transform",
          checked ? "translate-x-5" : "translate-x-0",
        )}
      />
```

6. **Focus rings & `prefers-reduced-motion` (`apps/web/src/styles/app.css`)**:

```css
/* apps/web/src/styles/app.css — target additions in @layer base */
  a:focus-visible,
  button:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible,
  [tabindex]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }
  }
```

## Repo conventions to follow

- Follow `packages/ui/src/components/dialog.tsx` and `packages/ui/src/components/collapsible.tsx` for wrapping Radix UI primitives with `React.forwardRef` + `cn(...)` + Tailwind styling.
- Follow `apps/web/src/brain-graph.tsx:974` (`<div aria-live="polite" className="brain-webgl-fallback" role="status">`) as the repo's existing exemplar for polite live status announcements.
- Keep existing visible button text (`Inspect`, `Forget`) intact so Playwright locators (`getByRole("button", { name: /Inspect/i })`) and visual layout remain consistent (check `apps/web/e2e/dashboard.spec.ts` for any exact `"Inspect"` or `"Forget"` button selectors and verify they still match — note `aria-label` overrides accessible name, so if any E2E test uses `{ name: "Inspect", exact: true }`, either update the test to match the contextual name or use `aria-describedby` / visually hidden `<span className="sr-only"> {snippet}</span>`!).

## Steps

1. Install `@radix-ui/react-tooltip` in `packages/ui` (`bun add --cwd packages/ui @radix-ui/react-tooltip`) and add `packages/ui/src/components/tooltip.tsx` exporting `TooltipProvider`, `Tooltip`, `TooltipTrigger`, `TooltipContent`; re-export from `packages/ui/src/index.ts`.
2. Wrap children in `<TooltipProvider delayDuration={200}>` inside `apps/web/src/routes/__root.tsx`.
3. Update `packages/ui/src/components/switch.tsx` to `h-6 w-11` with `h-5 w-5` thumb (`translate-x-5`).
4. Update `apps/web/src/dashboard-components.tsx`:
   - Add `aria-sort` on sortable `<TableHead>` cells and `aria-hidden="true"` on sort arrows; omit the disabled `<button>` wrapper on non-sortable header cells (like `actions`).
   - Add row-contextual accessible names on **Inspect** and **Forget** buttons (check `apps/web/e2e/dashboard.spec.ts` first to confirm whether exact name assertions need updating).
   - Add `aria-live="polite" role="status"` on the filtered row-count element.
5. Replace all three `<span title>` help icons with `<Tooltip>` + focusable `<button>` triggers (`apps/web/src/routes/index.tsx:1371-1377`, `apps/web/src/admin-components.tsx:387-393`, and outside the trigger button at `apps/web/src/admin-components.tsx:619-649`).
6. Add the skip-to-main-content link and `id="main-content" tabIndex={-1}` on `<main>` in `apps/web/src/routes/index.tsx` (or `_workspace.tsx` if Plan 003 already landed).
7. Add `aria-live="polite" role="status"` on `lastExport` / `lastIndexRepair`, `lastAccountDeletion`, and `jsonStatus` (using `role="alert"` on error).
8. Update `apps/web/src/styles/app.css` with unified `:focus-visible` outlines and `@media (prefers-reduced-motion: reduce)`.
9. Re-read `git diff` and remove unrelated churn.

## Boundaries

- Only dependency allowed: `@radix-ui/react-tooltip` in `packages/ui` (consistent with the existing `@radix-ui/*` suite). Do NOT add any other dependency.
- Do NOT nest interactive elements (`<button>` inside `<button>` or `<a>` inside `<button>`).
- Do NOT break visual spacing in `apps/web/e2e/layout-and-shell.spec.ts` or `apps/web/e2e/dashboard.spec.ts`.
- STOP if the cited lines have drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` reports zero new diagnostics and score does not regress.
  - `bun run build` (including `web:bundle:check`), `bun run verify`, and `bun run format:check` pass.
  - `bun run test:e2e:local` passes across all specs (especially `dashboard.spec.ts`, `layout-and-shell.spec.ts`, `brain-and-lab.spec.ts`).
- **Behavior check**:
  1. Load `/`, press `Tab` once: confirm **"Skip to main content"** becomes visible; press `Enter` and confirm focus moves to `<main id="main-content">`.
  2. Tab to table column headers (`Type`, `Memory`, `Updated`), press `Enter`: inspect DOM to confirm `<th aria-sort="ascending">` / `"descending"` toggles accurately.
  3. Inspect **Inspect** and **Forget** buttons in the Accessibility Tree: confirm each includes the memory snippet in its accessible name.
  4. Tab to each of the 3 help `?` buttons (header quota bar, Settings Usage card, Settings Delete account header): confirm the Radix Tooltip opens on keyboard focus and closes on `Escape`.
  5. Inspect any `<Switch>` in Memory Lab or Brain Display drawer: confirm rendered bounding box height is `>= 24px`.
  6. Enable `Emulate CSS media feature prefers-reduced-motion: reduce` in Chrome DevTools Rendering panel: confirm hover transforms, sidebar transitions, and loading skeleton pulses are suppressed.
- **Done when**: All 7 a11y gaps are verified via keyboard + Accessibility Tree + reduced-motion emulation, `@openmemory/ui` exports `Tooltip*`, `<Switch>` is `>= 24px`, and all mechanical checks pass.
