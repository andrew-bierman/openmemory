import type { ReadinessSnapshot } from "@openmemory/client";
import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { ChevronDown } from "lucide-react";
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
}: Readonly<{ semanticIndex: ReadinessSnapshot["semanticIndex"] | null }>) {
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
          {formatSemanticIndexStatus(semanticIndex?.status)}
        </Badge>
      </div>
      <dl className="m-0 grid gap-2.5">
        <DefinitionRow
          label="Expected vectors"
          value={String(semanticIndex?.expectedVectors ?? 0)}
        />
        <DefinitionRow
          label="Stale candidates"
          value={String(semanticIndex?.staleVectorCandidates ?? 0)}
        />
        <DefinitionRow
          label="Checked sample"
          value={String(semanticIndex?.checkedVectorSample ?? 0)}
        />
        <DefinitionRow
          label="Missing sample"
          value={semanticIndex?.missingVectorSample.join(", ") || "None"}
        />
        <DefinitionRow
          label="Stale sample"
          value={semanticIndex?.staleVectorSample.join(", ") || "None"}
        />
      </dl>
    </section>
  );
}

function RerankSection({
  rerank,
  rerankStatus,
}: Readonly<{
  rerank: ReadinessSnapshot["rerank"] | null;
  rerankStatus: string;
}>) {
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
          {rerankStatus}
        </Badge>
      </div>
      <dl className="m-0 grid gap-2.5">
        <DefinitionRow label="Status" value={rerank?.status ?? "loading"} />
        <DefinitionRow
          label="Model"
          value={rerank?.model ?? "Not configured"}
        />
        <DefinitionRow
          label="Workers AI"
          value={rerank?.workersAiConfigured ? "configured" : "missing"}
        />
        <DefinitionRow
          label="Timeout budget"
          value={rerank ? `${rerank.timeoutMs}ms` : "Loading"}
        />
      </dl>
    </section>
  );
}

/** Collapsed-by-default semantic index and rerank diagnostics. */
export function DiagnosticsCollapsible({
  readiness,
  rerankStatus,
}: Readonly<{ readiness: ReadinessSnapshot | null; rerankStatus: string }>) {
  return (
    <Collapsible className="group min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <CollapsibleTrigger asChild>
        <button
          className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span>Index &amp; rerank diagnostics</span>
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 grid-cols-1 gap-3 border-t border-border p-3.5 lg:grid-cols-2">
        <SemanticIndexSection
          semanticIndex={readiness?.semanticIndex ?? null}
        />
        <RerankSection
          rerank={readiness?.rerank ?? null}
          rerankStatus={rerankStatus}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}
