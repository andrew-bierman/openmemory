import type { ReadinessSnapshot } from "@openmemory/client";

export type BindingFilter = "all" | "configured" | "missing";

export type BindingEntry = Readonly<{
  configured: boolean;
  key: string;
}>;

export type BindingSummary = Readonly<{
  configured: number;
  entries: readonly BindingEntry[];
  missing: number;
  total: number;
}>;

/** Summarizes Worker binding readiness in a single pass. */
export function summarizeBindings(
  bindings: Record<string, boolean> | null | undefined,
): BindingSummary {
  if (!bindings) {
    return { configured: 0, entries: [], missing: 0, total: 0 };
  }
  const entries: BindingEntry[] = [];
  let configured = 0;
  let missing = 0;
  for (const [key, isConfigured] of Object.entries(bindings)) {
    entries.push({ configured: Boolean(isConfigured), key });
    if (isConfigured) {
      configured += 1;
    } else {
      missing += 1;
    }
  }
  return { configured, entries, missing, total: entries.length };
}

/** Filters Worker binding entries by configured/missing status. */
export function filterBindings(
  entries: readonly BindingEntry[],
  filter: BindingFilter,
): readonly BindingEntry[] {
  if (filter === "all") {
    return entries;
  }
  const wantConfigured = filter === "configured";
  return entries.filter((entry) => entry.configured === wantConfigured);
}

/** Formats a readiness snapshot as structured JSON for operator diagnostics. */
export function formatReadinessDiagnosticsJson(
  readiness: ReadinessSnapshot | null,
): string | undefined {
  if (!readiness) {
    return undefined;
  }
  return JSON.stringify(
    {
      auth: {
        mode: readiness.auth.mode,
        socialProviders: readiness.auth.socialProviders,
      },
      bindings: readiness.bindings,
      graph: readiness.graph,
      mcp: {
        endpoint: readiness.mcp.endpoint,
        toolCount: readiness.mcp.tools.length,
        tools: readiness.mcp.tools,
      },
      rerank: readiness.rerank,
      semanticIndex: readiness.semanticIndex,
      tenant: readiness.tenant,
      warnings: readiness.warnings,
    },
    null,
    2,
  );
}
