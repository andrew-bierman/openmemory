---
title: "OpenMemory: Try, Compare and Leave a Lens - Plan"
type: feat
date: 2026-12-25
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# OpenMemory: Try, Compare and Leave a Lens - Plan

## Goal Capsule

- **Objective:** In the dashboard, a person can try a view such as "coding" or a dreaming run, see exactly what it changes about recall, connect an agent to it, and leave it again, with every stored memory still as it was.
- **Means:** Add a lens to the workspace URL (KTD1), extend three read paths in the API (KTD2, KTD3), and make non-destructive dreaming the default choice in the dashboard (KTD5).
- **Authority hierarchy:** Requirements R1-R16 win on behavior, KTD1-KTD7 on mechanism. Units carry only local deltas.
- **Stop conditions:** Stop and report if a change needs a D1 or Durable Object schema change, a Cloudflare setting or a secret, or if any lens or trial action would change a stored memory's text, tags, status or dates.
- **Execution profile:** Three PRs. Each may be built on the branch of the PR it waits on.
- **Finisher:** `ce-work` implements each PR, runs `ce-code-review`, fixes findings and gets checks green. It then leaves the PR open for the owner's yes. Do not merge: every merge to `main` deploys the production Worker within minutes through Cloudflare Workers Builds, and the `D1 migrations (production)` job runs after CI. Do not run `bun run deploy` or the `Deploy API` workflow.

---

## Product Contract

### Summary

The API, MCP server and CLI already have lenses and dreaming that leaves memories alone. The dashboard has neither: it cannot create a lens, read through one, or run a dream that does not rewrite memories.
This plan adds that whole loop to the dashboard: make a lens, preview it, use it, compare it, connect an agent to it, and leave it.

### Problem Frame

Everything below was read at `2443c08`, the head of `main`, which includes merged PR #232 and PR #233.

- **No lens in the dashboard.** The word appears once in `apps/web/src`, as a label in the Dream Journal. Lenses must be made with `PUT /v1/lenses/:id` by hand.
- **The only dream button rewrites memories.** `useDreamMachine` calls `api.analyzeDream({ useAi })`, so `nonDestructive` is `false`. "Weave & Clean Graph" then merges tags and supersedes duplicates when applied.
- **The list ignores a lens.** `GET /v1/memories` has no `lens` filter, and it answers with every memory when one is sent. A lens cannot fill the Memories table.
- **Nothing explains a consolidated lens.** `findRedundantMemoryIds` knows which memory stands in for which, but returns only ids, and no route exposes them.
- **Snapshots forget lenses.** `writeSnapshotObject` stores memories, edges and plugins. A purge deletes `memory_lenses`, and restoring the safety snapshot does not bring them back.
- **The Lab overstates itself.** `useContextQuery` sends only the result limit and the history switch. Weights, hops, decay, reranking and consolidation settings reach no API, yet `RecallReasoning` shows them as the "Retrieval trace" of a recall.
- **Copied commands can fail.** `mcp-clients.ts` prints the MCP URL without quotes. With `?sandbox=` or `?lens=`, zsh reads `?` as a file pattern and stops.

### Requirements

**Make a lens**

- R1. A person can create, edit and delete a lens in the dashboard, starting blank or from a starter that only fills in the form.
- R2. Before saving, the form shows how many memories the lens would hold and up to ten of them.
- R3. A lens with no rule is never saved by accident: the form says it holds everything and asks for a clear choice.
- R4. Creating a lens never overwrites an existing one with the same id.
- R5. From a memory, a person can put it in a lens, keep it out, or let the rules decide.

**Use and leave it**

- R6. With a lens active, the Memories table, recall, profile and Brain show only what the lens shows, and the page always says which lens is active. Anything that still covers all memories is labelled so.
- R7. One click leaves the lens. The lens stays active across navigation and reload, and is dropped when the person switches graph.
- R8. A memory saved while a lens is active also goes into that lens, unless the person unticks it.
- R9. Deleting a lens says that no memory is deleted. A link to a deleted lens says so, and never falls back to all memories unannounced.

**Try dreaming safely**

- R10. The dashboard's first choice for dreaming leaves stored memories as they are. Rewriting memories is a separate, clearly worded choice, and is not offered inside a lens.
- R11. A person can see every memory that a consolidated lens hides, why, and what stands in for it.
- R12. A person can run one question through all memories and through the lens, side by side, with the differences marked.

**Keep it and connect it**

- R13. Restoring a snapshot brings back lenses that no longer exist and leaves existing ones alone.
- R14. The Connect page gives a working MCP address for the active lens, and every copied shell command is quoted.
- R15. The Lab and the retrieval trace show only settings that took part in the recall.

**Proof**

- R16. A real browser, Worker and MCP client prove that trying and leaving a lens keeps each memory's text, tags, status and dates.

### Key Decisions

- **Non-destructive is the default dream (planner's proposal).** People should be able to try a memory approach without risking what they have. Governs R10.
- **Starters are form text, not built-in lenses.** The API promises that none exist until the user creates one. Governs R1.
- **Say "lens" everywhere.** The docs, API, MCP and CLI use the word. Governs R1, R6.

### Key Flows

- F1. Try a coding lens
  - **Trigger:** The person opens the Lens menu and chooses New lens, then the Coding starter.
  - **Steps:** They pick tags from their own; the preview updates; they save; the lens becomes active; the table and recall narrow; Exit returns to all memories.
  - **Covered by:** R1-R3, R6, R7
- F2. Try dreaming in it
  - **Trigger:** With a lens active, the person chooses "Find overlaps" in Brain.
  - **Steps:** Proposals say "hide in this lens", "link" or "add a procedure"; they apply some; the lens hides what was marked if "Hide what dreaming found redundant" is on; Compare shows the effect; Undo brings it all back.
  - **Covered by:** R10-R12

### Acceptance Examples

- AE1. Covers R2, R6. Given three memories tagged `code` and two tagged `home`, a lens on `code` previews 3, then the table shows 3 and recall for a `home` fact returns none.
- AE2. Covers R4. Given a lens `coding` made in another tab, saving a new lens named "Coding" shows that the id is taken and changes nothing.
- AE3. Covers R10, R11, R16. Given two near-duplicates in a consolidated lens, applying the run hides one in the lens. The hidden list names both. `GET /v1/memories/:id` returns the same text, tags, status and dates for each as before, and Undo shows both again.
- AE4. Covers R9. Given `?lens=gone`, the page says the lens no longer exists and offers "Show all memories". It lists no memory until that is chosen.
- AE5. Covers R13. Given a lens and a snapshot, purging and then restoring brings the lens and its hand-picked memories back.

### Scope Boundaries

- Merged PR #233 owns the dream engine, the lens-scoped runs, the MCP `dream` tools and the CLI. Call them, do not change their rules.
- Operator console, plugins, team sharing, scheduled dreaming and new retrieval weights in the API are separate work.

### Open Questions

- Deferred, owner's: which starters to offer. Default: Coding, Work, Personal and Blank.
- Deferred, owner's: whether the rewriting dream stays in the dashboard. Default: yes, as the second choice, with its safety snapshot and Undo.
- Deferred, owner's: whether unused Lab settings should be removed. Default: keep them saved, under a closed group named "Saved, not used yet".

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The active lens is `?lens=<id>`, like `?sandbox=<id>`.** Validate it with `LensIdSchema`, keep it with `retainSearchParams`, and clear it in `useSwitchSandbox`. `WorkspaceConnection` exposes `lensId`.
- KTD2. **Filter the list in the API.** Add `lens` to `GET /v1/memories`. It selects the page shape, joins the cursor fingerprint, and answers `404 lens_not_found` for an unknown id. In SQL, reuse `openLensView(...).sqlFor("m")` in both the page and the count query. Statuses other than `active` read whole history, as recall does.
- KTD3. **Two small read routes.** `POST /v1/lenses/preview` takes the body of a lens and returns `{ total, sample }` without saving. `GET /v1/lenses/:id/hidden` returns `{ items: [{ memory, standIn, reason }], truncated }`, where `reason` is `duplicate`, `outdated` or `distilled`. Make `findRedundantMemoryIds` build on one function that returns the pairs, so recall and the explanation cannot disagree. Leave the preview route `session_only`, which `classifyV1BearerAccess` already does for new POST routes.
- KTD4. **Only lens-aware reads carry the lens in their cache key.** Add `lens` to a read scope used by memory pages, context, profile, lens graph and hidden. Account, stats and connections keep `queryScope`. Never show another lens's rows as placeholder data.
- KTD5. **The dream machine takes a mode.** Input is `{ useAi, lens, nonDestructive }`. Without a lens, "Find overlaps" sends `nonDestructive: true`, and "Rewrite memories" sends `false`. Changing lens or graph resets the machine, so a run is never applied from another view.
- KTD6. **Brain uses `GET /v1/lenses/:id/graph`.** It already drops edges that belong to other lenses. Ask for 500 and show its `truncated` flag as text.
- KTD7. **Create checks first.** `PUT` replaces silently, so the form refetches the lens list right before a create and stops if the id exists. The id comes from the name, is shown, and cannot change after saving.

### Assumptions

- A consolidated lens recomputes its hidden set on each page read. Measure it in `apps/api/test/lens-scale.test.ts` before adding any cache.

### Risks & Dependencies

| Risk | Mitigation |
| --- | --- |
| Compare uses two daily recalls each time | Run it on a button press only, and say so there |
| Bundle and React Doctor limits in CI | Load the lens dialog and compare panel lazily, as `sandbox-controls.tsx` does |
| Version check fails a PR | Bump each touched workspace, then run `bun run semver:check` |

### Sources

- The Lenses and Dreaming sections of `docs/api.md` and `docs/mcp.md`.
- `apps/web/src/features/sandboxes/` for the menu, banner, dialogs and URL pattern to follow.
- `apps/web/e2e/history-and-sandboxes.spec.ts` for the E2E style. The suite runs a real local Worker.

---

## Implementation Units

### PR1: Let the API answer lens questions

Waits on: nothing. PR #233, which it builds on, is merged.

### U1. List memories through a lens

- **Goal:** The Memories list can page and count inside a lens.
- **Requirements:** R6, R9
- **Dependencies:** none
- **Files:** `apps/api/src/memory-pagination.ts`, `apps/api/src/memory-graph.ts`, `apps/api/src/index.ts`, `packages/client/src/index.ts`, `apps/api/test/memory-pagination.test.ts`, `apps/api/test/lens-scale.test.ts`, `docs/api.md`
- **Approach:** Per KTD2.
- **Test scenarios:**
  - A lens with 120 of 200 memories pages with no repeat and no gap, for every sort and order.
  - A lens combined with search, type and tag filters gives the overlap, and `totalEstimate` matches.
  - A cursor from one lens used with another, or with none, is `invalid_cursor`.
  - A consolidated lens leaves out the duplicate in `active` and shows it in `historical`.
  - An unknown lens is 404 over HTTP, also when only `lens` and `limit` are sent.
- **Verification:** `docs/api.md` no longer says that lenses do not apply to `GET /v1/memories`.

### U2. Preview and explain a lens

- **Goal:** A person can see what a lens would hold, and what it hides.
- **Requirements:** R2, R11
- **Dependencies:** none
- **Files:** `apps/api/src/index.ts`, `apps/api/src/memory-graph.ts`, `packages/client/src/index.ts`, `apps/api/test/lenses.test.ts`, `apps/api/test/v1-bearer-access.test.ts`, `apps/api/test/http.integration.test.ts`, `docs/api.md`
- **Approach:** Per KTD3. The preview ignores assignments for a new lens and honors them when the body names a saved id.
- **Test scenarios:**
  - The preview count equals the list count after saving the same rules, for tags, types, exclusions and `assigned`.
  - A preview writes no row: `listLenses` and a full export are the same before and after.
  - Hidden items carry the right reason for a duplicate, an outdated fact and a distilled episode, and vanish when the run is undone.
  - A bearer token gets `session_required` for the preview and can read the hidden list with `memory:read`.
- **Verification:** One function produces the pairs for recall and for the route.

### U3. Snapshots keep lenses

- **Goal:** Undoing a purge or going back to a snapshot also brings lenses back.
- **Requirements:** R13
- **Dependencies:** none
- **Files:** `apps/api/src/snapshots.ts`, `apps/api/src/memory-graph.ts`, `apps/api/test/snapshots.test.ts`, `docs/snapshots-and-sandboxes.md`
- **Approach:** Store `exportLenses()` in the snapshot beside `plugins`. On a replace restore, add back lenses whose id is missing, with their assignments, and leave the rest alone. The preview and the result report `lensesRestored`. Older snapshots without the field restore as today.
- **Test scenarios:** AE5; a lens changed since the snapshot keeps its new rules; a merge restore touches no lens; the 50-lens limit is respected and reported; an old snapshot file still restores; a damaged `lenses` field is refused before any write.
- **Verification:** One integration test runs snapshot, purge and restore over HTTP with local R2 storage.

### PR2: The lens loop in the dashboard

Waits on: PR1 to merge and deploy first, because the dashboard calls its routes. Build on its branch until then.

### U4. Active lens in the workspace

- **Goal:** Choosing, using and leaving a lens works on every page.
- **Requirements:** R6, R7, R9
- **Dependencies:** U1
- **Files:** `apps/web/src/routes/_workspace.tsx`, new `apps/web/src/features/lenses/` (search, queries, menu, banner), `apps/web/src/features/workspace/workspace-context.tsx`, `query-keys.ts`, `queries.ts`, `workspace-shell.tsx`, `apps/web/src/features/sandboxes/use-switch-sandbox.ts`, `apps/web/src/features/brain/use-brain-graph-data.ts`, new `apps/web/e2e/lenses.spec.ts`
- **Approach:** Per KTD1, KTD4 and KTD6. Show the lens in the header strip, beside the sandbox strip when both are on. Label the metric cards "All memories" while a lens is active.
- **Test scenarios:**
  - AE1 and AE4 in the browser.
  - The lens survives navigation, reload and Back. Exit removes it from the URL.
  - Switching between two lenses with a slow response never shows rows of the first under the name of the second.
  - Forking a sandbox with a lens active clears the lens, and the fork lists the same lenses.
- **Verification:** `query-keys.test.ts` proves that two lenses never share a key.

### U5. Create, edit and assign

- **Goal:** F1 works from start to finish.
- **Requirements:** R1, R2, R3, R4, R5, R8, R9
- **Dependencies:** U2, U4
- **Files:** `apps/web/src/features/lenses/` (dialog, starters), `apps/web/src/features/memories/memory-detail.tsx`, `apps/web/src/features/workspace/remember-dialog.tsx`, `apps/web/e2e/lenses.spec.ts`
- **Approach:** Per KTD7. Suggest tags from the memories already loaded, most used first, and allow typing. Delay the preview and cancel old requests. Saving a memory with a lens active calls `assignLensMemories` after the create. If that second call fails, say that the memory was saved but is not in the lens, and offer a retry.
- **Test scenarios:**
  - F1 with the Coding starter, by keyboard only.
  - AE2 with two pages open.
  - Removing the last rule shows the "holds everything" notice and needs the extra tick.
  - Keep out a match, then let the rules decide: it leaves the table and comes back.
  - Delete the active lens: the page returns to all memories and the total is unchanged.
  - Remember with the box ticked and unticked. No tag is added.
- **Verification:** No request from this feature is a `PATCH` or `DELETE` on `/v1/memories`.

### U6. Safe dreaming and compare

- **Goal:** F2 works, and its effect can be seen.
- **Requirements:** R10, R11, R12
- **Dependencies:** U4, U5
- **Files:** `apps/web/src/features/brain/dream-machine.ts`, `dream-journal-panel.tsx`, `dream-machine.test.ts`, new `apps/web/src/features/lenses/compare-panel.tsx`, `apps/web/src/features/workspace/queries.ts`, `apps/web/e2e/brain-and-lab.spec.ts`, new `apps/web/e2e/lens-dreaming.spec.ts`
- **Approach:** Per KTD5. Word proposals by what the mode does: "Hide in this lens" is not "merge". Without a consolidated lens, say that marks have no visible effect until one is used, and link to the setting. The journal shows runs of the active lens, with a switch for all runs. Compare lists both results in rank order, marks memories found on one side only, and shows the hidden list below.
- **Test scenarios:**
  - AE3, with the stored records read over HTTP before, after apply and after Undo.
  - The first dream button sends `nonDestructive: true`. With a lens active, no rewriting choice is in the page.
  - "Rewrite memories" still takes its safety snapshot, and its Undo restores the superseded memory.
  - Start an analysis, switch lens before it returns: nothing can be applied.
  - Compare marks the duplicate as "only in all memories".
- **Verification:** The E2E applies and undoes a real run.

### PR3: Connect an agent, and an honest Lab

Waits on: PR2 to merge first. Build on its branch until then.

### U7. Connect an agent to a lens

- **Goal:** The copied address works in a shell and keeps the agent inside the lens.
- **Requirements:** R14, R16
- **Dependencies:** U4
- **Files:** `apps/web/src/features/connect/mcp-clients.ts`, `mcp-setup.tsx`, `connect-presets.test.ts`, `apps/web/e2e/lenses.spec.ts`, `.github/workflows/ci.yml`, `docs/mcp.md`, `README.md`
- **Approach:** `getMcpEndpoints` takes a sandbox and a lens and builds the query with `URLSearchParams`. Quote the URL in every `bash` snippet. Beside the address say that new memories go into the lens, and that a lens is not a permission: the same sign-in can still read everything.
- **Test scenarios:**
  - Every preset with neither, one or both parameters gives an address that parses back to the same values.
  - Each `bash` snippet, run by a real `bash` and `zsh -f` with a stub command first on the path, passes the exact address as one argument. Install `zsh` in the CI job.
  - E2E: copy the address from the page, connect the MCP SDK client to the local Worker with it, `remember` and `recall`; the new memory appears in the open lens and a memory outside it does not appear in recall.
- **Verification:** No snippet holds an unquoted `?`.

### U8. An honest Lab and trace

- **Goal:** People can trust what the Lab says it did.
- **Requirements:** R15
- **Dependencies:** none
- **Files:** `apps/web/src/memory-lab.tsx`, `apps/web/src/features/memories/recall-panel.tsx`, `recall-model.ts`, `apps/web/e2e/brain-and-lab.spec.ts`, `docs/features.md`, `docs/roadmap.md`
- **Approach:** Split Lab controls into "Used by dashboard recall", "Used by Remember and Brain" and the closed group from the open question. Decide by tracing each field of `MemoryLabConfig` to its reader. The trace shows the lens, result limit, history switch and per-memory signals that the API returned. Keep the JSON format and saved configs.
- **Test scenarios:**
  - The trace of a recall matches the request body that the browser sent.
  - Changing the result limit changes the next request. Changing a weight changes nothing in it, and that control sits in the closed group.
- **Verification:** "Changes apply live" is gone from the Lab, and no badge shows a value that was not sent or returned.

---

## Verification Contract

| Check | Command | Applies to |
| --- | --- | --- |
| Types, unit tests, guards | `bun run verify` | every PR |
| Format, lint, versions | `bun run format:check && bun run lint && bun run semver:check` | every PR |
| Build and bundle limits | `bun run build && bun run react-doctor:check` | every PR |
| Worker integration | `bun run test:integration:local` | every PR |
| MCP protocol | `bun run test:mcp:sdk` | PR1, PR3 |
| Browser E2E | `bun run test:e2e:local` | every PR |

All of these run on Linux without cloud access, on the ports set in the repository.
Record the tested SHA in each PR. A skipped job is not evidence.

### Polish checklist

- Lens menu, dialog, banner and Compare at 390, 768 and 1440 wide, light and dark, with no sideways scroll.
- Loading, no match, error, signed-out, recall limit and deleted-lens states each have their own words.
- Every control works by keyboard, has a name, and returns focus when its dialog closes. Preview counts are announced.
- A 120-character lens name and accented or emoji tags fit.
- The word "clean" no longer appears on a button that rewrites memories.

## Definition of Done

- R1-R16 are met, and each acceptance example has a named automated test.
- Every PR has a completed `ce-code-review` with no open P0-P2 finding and green checks, and waits open for the owner's merge.
- `CHANGELOG.md`, `ROADMAP.md`, `docs/api.md`, `docs/mcp.md` and `docs/snapshots-and-sandboxes.md` describe what the PRs do.
- No test, ratchet or limit was loosened. Abandoned attempts and debug output are gone from the diff.
- The final report lists the owner's steps, merge and production deploy of PR1 before PR2, and the three open questions.
