import type { ReadinessSnapshot } from "@openmemory/client";
import { StatusDot } from "@openmemory/ui";
import type { LoadState } from "../workspace/load-state";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import {
  formatBindingLabel,
  formatWarningLabel,
  PANEL_SECTION_CLASS,
  SECTION_LABEL_CLASS,
} from "./readiness-format";

export function BindingsSection({
  configuredBindings,
  readiness,
  readinessState = readiness ? "ready" : "loading",
}: Readonly<{
  configuredBindings: number;
  readiness: ReadinessSnapshot | null;
  readinessState?: LoadState;
}>) {
  const bindings = readiness ? Object.entries(readiness.bindings) : [];
  return (
    <section className={PANEL_SECTION_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={SECTION_LABEL_CLASS}>Cloudflare bindings</span>
        <strong className="text-xs font-semibold text-foreground tabular-nums">
          <PendingValue className="w-4" state={readinessState}>
            {configuredBindings}
          </PendingValue>{" "}
          configured
        </strong>
      </div>
      <div className="binding-grid grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {bindings.map(([key, configured]) => (
          <div
            className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs font-medium text-foreground"
            key={key}
          >
            <StatusDot
              label={configured ? "Configured" : "Missing"}
              tone={configured ? "ok" : "warn"}
            />
            <span className="min-w-0 truncate">{formatBindingLabel(key)}</span>
          </div>
        ))}
        {bindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {readinessState === "loading"
              ? "Readiness loading…"
              : "Readiness unavailable."}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function WarningsSection({
  readinessState = "ready",
  warnings,
}: Readonly<{ readinessState?: LoadState; warnings: readonly string[] }>) {
  return (
    <section className={PANEL_SECTION_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={SECTION_LABEL_CLASS}>Warnings</span>
        <strong className="text-xs font-semibold text-foreground tabular-nums">
          <PendingValue className="w-4" state={readinessState}>
            {warnings.length}
          </PendingValue>
        </strong>
      </div>
      {readinessState === "loading" ? (
        <PendingBlock className="h-10" label="Loading readiness warnings" />
      ) : readinessState !== "ready" ? (
        <p className="text-xs text-muted-foreground">
          Readiness warnings are unavailable.
        </p>
      ) : warnings.length === 0 ? (
        <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs">
          <StatusDot tone="ok" />
          <span className="font-medium text-foreground">
            No readiness warnings
          </span>
        </div>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {warnings.map((warning) => (
            <li
              className="flex min-w-0 items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
              key={warning}
            >
              <StatusDot tone="warn" />
              <span className="break-words">{formatWarningLabel(warning)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
