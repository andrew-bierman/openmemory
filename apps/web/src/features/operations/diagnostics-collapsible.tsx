import type { ReadinessSnapshot } from "@openmemory/client";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { ChevronDown } from "lucide-react";
import { memo } from "react";
import type { LoadState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
import { DefinitionRow } from "./definition-row";
import {
  AMBER_BADGE_CLASS,
  formatSemanticIndexStatus,
  SECTION_LABEL_CLASS,
} from "./readiness-format";

const INNER_SECTION_CLASS =
  "grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4";

function SemanticIndexSection({
  semanticIndex,
  state,
}: Readonly<{
  semanticIndex: ReadinessSnapshot["semanticIndex"] | null;
  state: LoadState;
}>) {
  const pending = (value: string) => (
    <PendingValue className="w-12" state={state}>
      {value}
    </PendingValue>
  );
  return (
    <section className={INNER_SECTION_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={SECTION_LABEL_CLASS}>Semantic index</span>
        <Badge
          className={
            semanticIndex?.repairRecommended ? AMBER_BADGE_CLASS : undefined
          }
          variant="outline"
        >
          {pending(formatSemanticIndexStatus(semanticIndex?.status))}
        </Badge>
      </div>
      <dl className="m-0 grid gap-2.5">
        <DefinitionRow
          label="Expected vectors"
          value={pending(String(semanticIndex?.expectedVectors ?? 0))}
        />
        <DefinitionRow
          label="Stale candidates"
          value={pending(String(semanticIndex?.staleVectorCandidates ?? 0))}
        />
        <DefinitionRow
          label="Checked sample"
          value={pending(String(semanticIndex?.checkedVectorSample ?? 0))}
        />
        <DefinitionRow
          label="Missing sample"
          value={pending(
            semanticIndex?.missingVectorSample.join(", ") || "None",
          )}
        />
        <DefinitionRow
          label="Stale sample"
          value={pending(semanticIndex?.staleVectorSample.join(", ") || "None")}
        />
      </dl>
    </section>
  );
}

function RerankSection({
  rerank,
  rerankStatus,
  state,
}: Readonly<{
  rerank: ReadinessSnapshot["rerank"] | null;
  rerankStatus: string;
  state: LoadState;
}>) {
  const pending = (value: string) => (
    <PendingValue className="w-20" state={state}>
      {value}
    </PendingValue>
  );
  return (
    <section className={INNER_SECTION_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={SECTION_LABEL_CLASS}>Recall rerank</span>
        <Badge
          className={
            rerank?.status === "misconfigured" ? AMBER_BADGE_CLASS : undefined
          }
          variant="outline"
        >
          {pending(rerankStatus)}
        </Badge>
      </div>
      <dl className="m-0 grid gap-2.5">
        <DefinitionRow
          label="Status"
          value={pending(rerank?.status ?? "unknown")}
        />
        <DefinitionRow
          label="Model"
          value={pending(rerank?.model ?? "Not configured")}
        />
        <DefinitionRow
          label="Workers AI"
          value={pending(
            rerank?.workersAiConfigured ? "configured" : "missing",
          )}
        />
        <DefinitionRow
          label="Timeout budget"
          value={pending(`${rerank?.timeoutMs ?? "?"}ms`)}
        />
      </dl>
    </section>
  );
}

/** Collapsed-by-default semantic index and rerank diagnostics. */
export const DiagnosticsCollapsible = memo(function DiagnosticsCollapsible({
  readiness,
  readinessState = readiness ? "ready" : "loading",
  rerankStatus,
}: Readonly<{
  readiness: ReadinessSnapshot | null;
  readinessState?: LoadState;
  rerankStatus: string;
}>) {
  return (
    <Collapsible className="group min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <CollapsibleTrigger asChild>
        <Button
          className="h-auto min-h-10 w-full justify-between gap-2 rounded-none px-3.5 py-2 text-left whitespace-normal"
          type="button"
          variant="ghost"
        >
          <span>Index &amp; rerank diagnostics</span>
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 grid-cols-1 gap-3 border-t border-border p-3.5 lg:grid-cols-2">
        <SemanticIndexSection
          semanticIndex={readiness?.semanticIndex ?? null}
          state={readinessState}
        />
        <RerankSection
          rerank={readiness?.rerank ?? null}
          rerankStatus={rerankStatus}
          state={readinessState}
        />
      </CollapsibleContent>
    </Collapsible>
  );
});
