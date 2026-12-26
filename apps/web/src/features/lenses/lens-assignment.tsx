import type { Lens, LensAssignmentInput } from "@openmemory/client";
import { Button, Label, NativeSelect } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { formatError } from "../../lib/format";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import { lensLabel } from "./lens-model";
import { EMPTY_LENSES, useActiveLens, useLensesQuery } from "./lens-queries";

const CHOICES = [
  { label: "Put in", list: "include", outcome: "is in" },
  { label: "Keep out", list: "exclude", outcome: "stays out of" },
  { label: "Let rules decide", list: "clear", outcome: "follows the rules of" },
] as const satisfies ReadonlyArray<{
  label: string;
  list: keyof LensAssignmentInput;
  outcome: string;
}>;

type Choice = (typeof CHOICES)[number];

/** Puts one memory in a lens or keeps it out. The memory does not change. */
export function LensAssignment({ memoryId }: Readonly<{ memoryId: string }>) {
  const { api } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const active = useActiveLens().lens;
  const [chosenId, setChosenId] = useState<string | null>(null);
  const selectId = useId();
  const lens =
    lenses.find((item) => item.id === chosenId) ?? active ?? lenses[0];
  const assign = useMutation({
    mutationFn: async ({ choice, lens }: { choice: Choice; lens: Lens }) => {
      const { notFound } = await api.assignLensMemories(lens.id, {
        [choice.list]: [memoryId],
      });
      if (notFound.includes(memoryId)) {
        throw new Error("This memory no longer exists.");
      }
    },
    onError: (error) => toast.error(formatError(error)),
    onSuccess: (_result, { choice, lens }) => {
      toast.success(`This memory ${choice.outcome} “${lensLabel(lens)}”`);
      void invalidateMemoryGraph();
    },
  });
  if (!lens) {
    return null;
  }
  return (
    <section
      aria-label="Lens for this memory"
      className="grid min-w-0 gap-2 border-t border-border pt-2.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Label className="shrink-0 text-xs" htmlFor={selectId}>
          Lens
        </Label>
        <NativeSelect
          className="h-10 min-w-0 truncate text-xs sm:h-8"
          id={selectId}
          onChange={(event) => setChosenId(event.target.value)}
          value={lens.id}
        >
          {lenses.map((item) => (
            <option key={item.id} value={item.id}>
              {lensLabel(item)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-wrap gap-2">
        {CHOICES.map((choice) => (
          <Button
            className="h-10 sm:h-8"
            disabled={assign.isPending}
            key={choice.list}
            onClick={() => assign.mutate({ choice, lens })}
            size="sm"
            type="button"
            variant="outline"
          >
            {choice.label}
          </Button>
        ))}
      </div>
    </section>
  );
}
