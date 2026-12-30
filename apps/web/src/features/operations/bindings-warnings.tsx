import type { ReadinessSnapshot } from "@openmemory/client";
import { StatusDot } from "@openmemory/ui";
import { memo, useMemo, useState } from "react";
import type { LoadState } from "../workspace/load-state";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import {
  type BindingFilter,
  filterBindings,
  summarizeBindings,
} from "./operations-model";
import {
  formatBindingLabel,
  formatWarningLabel,
  PANEL_SECTION_CLASS,
  SECTION_LABEL_CLASS,
} from "./readiness-format";

const FILTER_PILL_BASE =
  "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const FILTER_PILL_ACTIVE = `${FILTER_PILL_BASE} border-primary bg-muted font-semibold text-foreground`;
const FILTER_PILL_IDLE = `${FILTER_PILL_BASE} border-border bg-card font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground`;

export const BindingsSection = memo(function BindingsSection({
  configuredBindings,
  readiness,
  readinessState = readiness ? "ready" : "loading",
}: Readonly<{
  configuredBindings: number;
  readiness: ReadinessSnapshot | null;
  readinessState?: LoadState;
}>) {
  const [filter, setFilter] = useState<BindingFilter>("all");
  const summary = useMemo(
    () => summarizeBindings(readiness?.bindings),
    [readiness?.bindings],
  );
  const showFilter =
    readinessState === "ready" && summary.configured > 0 && summary.missing > 0;
  const effectiveFilter = showFilter ? filter : "all";
  const visibleBindings = useMemo(
    () => filterBindings(summary.entries, effectiveFilter),
    [effectiveFilter, summary.entries],
  );

  return (
    <section className={PANEL_SECTION_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={SECTION_LABEL_CLASS}>Cloudflare bindings</span>
        <div className="flex flex-wrap items-center gap-2">
          {showFilter ? (
            <div
              aria-label="Filter Cloudflare bindings"
              className="flex flex-wrap items-center gap-1"
              role="group"
            >
              {(
                [
                  ["all", `All (${summary.total})`],
                  ["configured", `Ready (${summary.configured})`],
                  ["missing", `Missing (${summary.missing})`],
                ] as const
              ).map(([value, label]) => (
                <button
                  aria-pressed={effectiveFilter === value}
                  className={
                    effectiveFilter === value
                      ? FILTER_PILL_ACTIVE
                      : FILTER_PILL_IDLE
                  }
                  key={value}
                  onClick={() => setFilter(value)}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <strong className="text-xs font-semibold text-foreground tabular-nums">
            <PendingValue className="w-4" state={readinessState}>
              {configuredBindings}
            </PendingValue>{" "}
            configured
          </strong>
        </div>
      </div>
      <div className="binding-grid grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {visibleBindings.map(({ configured, key }) => (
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
        {summary.total === 0 ? (
          <p className="text-xs text-muted-foreground">
            {readinessState === "loading"
              ? "Readiness loading…"
              : "Readiness unavailable."}
          </p>
        ) : null}
      </div>
    </section>
  );
});

export const WarningsSection = memo(function WarningsSection({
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
});
