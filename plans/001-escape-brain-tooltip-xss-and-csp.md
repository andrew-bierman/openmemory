# 001 — Escape Brain Graph tooltip HTML (XSS) and harden web shell CSP

- **Status**: DONE (tooltip HTML escaping + hash-based SSR CSP & `_headers` CSP hardening complete)
- **Commit**: fb0f060
- **Severity**: HIGH
- **Category**: Security
- **Rule**: Beyond the scan
- **Estimated scope**: 4–5 files (~90 lines changed + unit/E2E tests)

## Problem

`react-force-graph-2d` (via `force-graph`) and `react-force-graph-3d` (via `3d-force-graph` / `three-render-objects`) render the string returned by `nodeLabel` and `linkLabel` into their tooltip DOM element using **`innerHTML`**. Because `node.title` is `memory.content` (untrusted user-, conversation-, or MCP-ingested text) and `link.relationship` is a graph relationship string, hovering a node containing HTML/script payloads such as `<img src=x onerror=alert(1)>` executes arbitrary JavaScript in the authenticated dashboard origin.

At the same time, the static web shell header file written by `scripts/render-web-shell.ts` only sets `Content-Security-Policy: frame-ancestors 'none'` — omitting `default-src`, `script-src`, `style-src`, `object-src`, `base-uri`, and `form-action`, leaving no defense-in-depth CSP against injected inline event handlers or third-party scripts on the dashboard.

Current code (verbatim):

```tsx
// apps/web/src/brain-graph.tsx:1153-1155 — current
              nodeId="id"
              nodeLabel={(rawNode) => (rawNode as KnowledgeNode).title}
              nodeVal={(rawNode) =>
```

```tsx
// apps/web/src/brain-graph-3d.tsx:201-203 — current
      linkLabel={(rawLink) =>
        showEdgeLabels ? (rawLink as Brain3DLink).relationship : ""
      }
```

```tsx
// apps/web/src/brain-graph-3d.tsx:220-225 — current
      nodeId="id"
      nodeLabel={(rawNode) => {
        const node = rawNode as Brain3DNode;
        return `${node.type.toUpperCase()} (${node.region}) — ${node.title}`;
      }}
      nodeOpacity={0.94}
```

```ts
// scripts/render-web-shell.ts:47-55 — current
const webHeadersPath = join(repoRoot, "apps/web/dist/client/_headers");
const ASSET_SECURITY_HEADERS = `/*
  Content-Security-Policy: frame-ancestors 'none'
  X-Frame-Options: DENY
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`;
```

**User impact**: Any ingested document, shared team memory, or MCP tool memory containing HTML executes JavaScript on hover in the Brain view (stored XSS). With no `script-src` CSP directive on the dashboard shell, an attacker can immediately read session-authenticated API responses (`/v1/memories`, `/v1/graph/export`, OAuth client endpoints). This is a P0 security fix.

## Target

Create a tiny, tested HTML-escaping utility (e.g. `apps/web/src/html-escape.ts`) and escape all strings returned to `nodeLabel` and `linkLabel` in both 2D and 3D graph renderers. Harden `ASSET_SECURITY_HEADERS` in `scripts/render-web-shell.ts` so the dashboard ships a restrictive CSP compatible with TanStack Start's hydrated bundle, Three.js/WebGL (`blob:` workers if needed, `data:` images), and same-origin/configured API calls.

```ts
// apps/web/src/html-escape.ts — target
const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}
```

```tsx
// apps/web/src/brain-graph.tsx:1153-1155 — target
              nodeId="id"
              nodeLabel={(rawNode) =>
                escapeHtmlText((rawNode as KnowledgeNode).title)
              }
              nodeVal={(rawNode) =>
```

```tsx
// apps/web/src/brain-graph-3d.tsx:201-203 — target
      linkLabel={(rawLink) =>
        showEdgeLabels
          ? escapeHtmlText((rawLink as Brain3DLink).relationship)
          : ""
      }
```

```tsx
// apps/web/src/brain-graph-3d.tsx:220-225 — target
      nodeId="id"
      nodeLabel={(rawNode) => {
        const node = rawNode as Brain3DNode;
        return escapeHtmlText(
          `${node.type.toUpperCase()} (${node.region}) — ${node.title}`,
        );
      }}
      nodeOpacity={0.94}
```

```ts
// scripts/render-web-shell.ts:47-55 — target
const webHeadersPath = join(repoRoot, "apps/web/dist/client/_headers");
const ASSET_SECURITY_HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https:; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
  X-Frame-Options: DENY
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`;
```

> **Note on inline bootstrap scripts**: Inspect the rendered `apps/web/dist/client/index.html` after `bun run build:web-shell`. If TanStack Start emits an inline `<script>` block for SSR dehydration (`$_TSR`), either compute its SHA-256 hash in `scripts/render-web-shell.ts` and include `'sha256-<hash>'` in `script-src` (preferred — never fall back to `'unsafe-inline'` for `script-src`!). Compute hashes over every inline `<script>` tag without a `src` attribute during `render-web-shell.ts` using `node:crypto`:
>
> ```ts
> import { createHash } from "node:crypto";
>
> const inlineScriptHashes = Array.from(
>   html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi),
>   (match) =>
>     `'sha256-${createHash("sha256").update(match[1] ?? "").digest("base64")}'`,
> );
> const scriptSrc = ["'self'", ...new Set(inlineScriptHashes)].join(" ");
> ```

## Repo conventions to follow

- Put pure helpers in standalone `.ts` modules (never exported from `.tsx` component files, avoiding `react-doctor/only-export-components`).
- Imitate the security-header policy pattern in `apps/api/src/index.ts:396-403` (`HTML_SECURITY_HEADERS`) and the Playwright security header assertions in `apps/web/e2e/security-headers.spec.ts:22-34`.
- Unit tests in `apps/web/src/*.test.ts` use `import { describe, expect, test } from "vitest";` — imitate `apps/web/src/connection-defaults.test.ts:1-15`.

## Steps

1. Create `apps/web/src/html-escape.ts` exporting `escapeHtmlText(value: string): string` as shown in Target.
2. Add focused unit tests in `apps/web/src/html-escape.test.ts` verifying escaping of `&`, `<`, `>`, `"`, `'`, full XSS payloads (`<img src=x onerror=alert(1)>`, `"><svg/onload=alert(1)>`), and preservation of plain Unicode text.
3. Update `apps/web/src/brain-graph.tsx`: import `escapeHtmlText` from `./html-escape` and wrap `nodeLabel` at line 1154. Also check if `linkLabel` is passed to `ForceGraph2D`; if added in the future, wrap it as well.
4. Update `apps/web/src/brain-graph-3d.tsx`: import `escapeHtmlText` from `./html-escape` and wrap both `linkLabel` (line 201-203) and `nodeLabel` (line 221-224).
5. Update `scripts/render-web-shell.ts:47-55`: compute SHA-256 hashes for any inline hydration `<script>` tags emitted in `html` and write the hardened `Content-Security-Policy` header in `ASSET_SECURITY_HEADERS` (no `unsafe-inline` or `unsafe-eval` in `script-src`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`).
6. Update `apps/web/e2e/security-headers.spec.ts` to assert that `/` returns a CSP containing `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, and `frame-ancestors 'none'`, and produces zero CSP console violations on initial load and Brain view hover.
7. Re-read `git diff` and remove any unrelated churn.

## Boundaries

- Do NOT change public props of `BrainKnowledgeMap` or `BrainGraph3D`.
- Do NOT add dependencies.
- Do NOT loosen `HTML_SECURITY_HEADERS` in `apps/api/src/index.ts`.
- Do NOT add `'unsafe-inline'` or `'unsafe-eval'` to `script-src` in `scripts/render-web-shell.ts`.
- STOP if the cited lines in `apps/web/src/brain-graph.tsx`, `apps/web/src/brain-graph-3d.tsx`, or `scripts/render-web-shell.ts` have drifted from commit `fb0f060`; report the drift instead of improvising.

## Verification

- **Mechanical**:
  - `npx react-doctor@latest --scope changed` reports no new diagnostics and the score does not regress from baseline (`49`).
  - `bun run --cwd apps/web test` passes (including `apps/web/src/html-escape.test.ts`).
  - `bun run build` succeeds (runs `vite build`, `scripts/render-web-shell.ts`, and `scripts/check-web-bundle.ts`). Inspect `apps/web/dist/client/_headers` to confirm the generated `Content-Security-Policy` line is well-formed and contains no `'unsafe-inline'` in `script-src`.
  - `bun run verify` and `bun run format:check` pass.
  - `bun run test:e2e:local` (specifically `apps/web/e2e/security-headers.spec.ts` and `apps/web/e2e/brain-and-lab.spec.ts`) passes with zero CSP violations in browser console.
- **Behavior check**:
  1. Capture a memory with literal content `<img src=x onerror="window.__xss=1"><b>bold</b>`.
  2. Open the **Brain** view (`/?view=graph`), hover the node in **2D Canvas** mode and **3D Brain** mode.
  3. Confirm the tooltip displays the literal text `<img src=x onerror="window.__xss=1"><b>bold</b>` (no bold rendering, no broken image element), `window.__xss` remains `undefined`, and DevTools Console shows zero CSP errors.
- **Done when**: Tooltip XSS payload renders inertly as escaped text in both 2D and 3D modes, `_headers` ships the hardened CSP with hash-based `script-src`, all tests/verify/E2E checks pass, and React Doctor score is not lower.
