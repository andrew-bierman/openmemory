import type { Lens, LensHidden, Memory } from "@openmemory/client";
import { Badge, Button, Input, Label } from "@openmemory/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Columns2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { formatError } from "../../lib/format";
import { useMemoryLabConfig } from "../../memory-lab-store";
import {
  isRecallLimitError,
  RECALL_LIMIT_MESSAGE,
} from "../memories/recall-model";
import { LIVE_QUERY } from "../workspace/live-queries";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import { useLensDialogs } from "./lens-controls";
import { lensLabel } from "./lens-model";

const QUESTION_MAX = 4_000;

const HIDDEN_REASONS: Record<LensHidden["items"][number]["reason"], string> = {
  distilled: "Part of a procedure",
  duplicate: "Duplicate",
  outdated: "Outdated",
};

/** One side of the comparison, in rank order. */
function ResultColumn({
  label,
  memories,
  onlyHere,
  otherIds,
}: Readonly<{
  label: string;
  memories: Memory[];
  onlyHere: string;
  otherIds: ReadonlySet<string>;
}>) {
  return (
    <section aria-label={label} className="grid min-w-0 content-start gap-2">
      <h4 className="m-0 truncate text-xs font-semibold text-foreground">
        {label} ({memories.length})
      </h4>
      {memories.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">Nothing recalled.</p>
      ) : (
        <ol className="m-0 grid list-none gap-1.5 p-0">
          {memories.map((memory, index) => (
            <li
              className="flex min-w-0 gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
              key={memory.id}
            >
              <span className="text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <span className="grid min-w-0 justify-items-start gap-1">
                <span className="wrap-anywhere text-foreground">
                  {memory.content}
                </span>
                {otherIds.has(memory.id) ? null : (
                  <Badge variant="secondary">{onlyHere}</Badge>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function useCompare(lens: Lens) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const limit = useMemoryLabConfig().config.retrieval.resultLimit;
  return useMutation({
    mutationFn: async (question: string) => {
      const options = { includeProfile: false, limit };
      const [all, inLens] = await Promise.all([
        api.getContext(question, options),
        api.getContext(question, { ...options, lens: lens.id }),
      ]);
      return { all: all.memories, inLens: inLens.memories, question };
    },
    // Settings shows the recalls left today; even a failed pair may use one.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["openmemory", "account"] }),
  });
}

function CompareResults({
  all,
  inLens,
  lens,
  question,
}: Readonly<{
  all: Memory[];
  inLens: Memory[];
  lens: Lens;
  question: string;
}>) {
  return (
    <div className="grid min-w-0 gap-2" data-testid="compare-results">
      <p className="m-0 text-xs wrap-anywhere text-muted-foreground">
        Recalled for “{question}”
      </p>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <ResultColumn
          label="All memories"
          memories={all}
          onlyHere="Only in all memories"
          otherIds={new Set(inLens.map((memory) => memory.id))}
        />
        <ResultColumn
          label={lensLabel(lens)}
          memories={inLens}
          onlyHere="Only in the lens"
          otherIds={new Set(all.map((memory) => memory.id))}
        />
      </div>
    </div>
  );
}

function HiddenList({ lens }: Readonly<{ lens: Lens }>) {
  const { api, canQueryTenant, readScope } = useWorkspace();
  const { openDialog } = useLensDialogs();
  const query = useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant && lens.consolidated === true,
    queryKey: workspaceKeys.lensHidden(readScope),
    queryFn: ({ signal }) => api.getLensHidden(lens.id, { signal }),
  });
  if (!lens.consolidated) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>This lens does not hide redundant memories.</span>
        <Button
          onClick={() => openDialog({ kind: "edit", lens })}
          size="sm"
          type="button"
          variant="outline"
        >
          Change
        </Button>
      </div>
    );
  }
  if (query.isPending) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        Loading hidden memories…
      </p>
    );
  }
  if (!query.data) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs" role="alert">
        <span className="text-destructive">
          Couldn’t load hidden memories: {formatError(query.error)}
        </span>
        <Button
          onClick={() => void query.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry
        </Button>
      </div>
    );
  }
  const { items, truncated } = query.data;
  if (items.length === 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">Nothing is hidden.</p>
    );
  }
  return (
    <>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {items.map(({ memory, reason, standIn }) => (
          <li
            className="grid min-w-0 justify-items-start gap-1 rounded-md border border-border bg-card px-3 py-2 text-xs"
            key={memory.id}
          >
            <Badge variant="outline">{HIDDEN_REASONS[reason]}</Badge>
            <span className="wrap-anywhere text-foreground">
              {memory.content}
            </span>
            <span className="wrap-anywhere text-muted-foreground">
              Shown instead: {standIn.content}
            </span>
          </li>
        ))}
      </ul>
      {truncated ? (
        <p className="m-0 text-xs text-muted-foreground">
          More are hidden than the {items.length} listed here.
        </p>
      ) : null}
    </>
  );
}

/** One question asked of everything and of the lens, and what the lens hides. */
export function ComparePanel({ lens }: Readonly<{ lens: Lens }>) {
  const [question, setQuestion] = useState("");
  const compare = useCompare(lens);
  const trimmed = question.trim();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (trimmed && !compare.isPending) {
      compare.mutate(trimmed);
    }
  };
  return (
    <section
      aria-label="Compare"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <h3 className="m-0 text-sm font-semibold tracking-tight text-foreground">
        Compare
      </h3>
      <form className="grid min-w-0 gap-1.5" onSubmit={submit}>
        <Label htmlFor="compare-question">
          Ask all memories and this lens the same question
        </Label>
        <div className="flex min-w-0 gap-2">
          <Input
            aria-describedby="compare-cost"
            className="h-10 min-w-0 sm:h-9"
            id="compare-question"
            maxLength={QUESTION_MAX}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="How do we deploy?"
            value={question}
          />
          <Button
            className="h-10 shrink-0 sm:h-9"
            disabled={!trimmed || compare.isPending}
            type="submit"
          >
            <Columns2 aria-hidden="true" />
            {compare.isPending ? "Comparing…" : "Compare"}
          </Button>
        </div>
        <p className="m-0 text-xs text-muted-foreground" id="compare-cost">
          Uses two of today’s recalls.
        </p>
      </form>
      {compare.error ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {isRecallLimitError(compare.error)
            ? RECALL_LIMIT_MESSAGE
            : `Couldn’t compare: ${formatError(compare.error)}`}
        </p>
      ) : null}
      {compare.data ? <CompareResults {...compare.data} lens={lens} /> : null}
      <section
        aria-label="Hidden in this lens"
        className="grid min-w-0 gap-2 border-t border-border pt-3"
      >
        <h4 className="m-0 text-xs font-semibold text-foreground">
          Hidden in this lens
        </h4>
        <HiddenList lens={lens} />
      </section>
    </section>
  );
}
