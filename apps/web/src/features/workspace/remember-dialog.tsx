import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  NativeSelect,
  Textarea,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { formatError, parseTags } from "../../lib/format";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { ErrorBanner } from "./error-banner";
import { useWorkspaceInvalidation } from "./queries";
import { useWorkspace, useWorkspaceFeedback } from "./workspace-context";

const MEMORY_TYPES = [
  ["fact", "Fact"],
  ["preference", "Preference"],
  ["decision", "Decision"],
  ["episode", "Episode"],
  ["insight", "Insight"],
  ["profile", "Profile"],
  ["procedure", "Procedure"],
] as const;

function useCreateMemory(onSaved: () => void) {
  const { api } = useWorkspace();
  const { setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  return useMutation({
    mutationFn: api.createMemory,
    onError: (caught) => {
      const message = formatError(caught);
      setError(message);
      toast.error(message);
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      onSaved();
      toast.success("Memory saved");
      void invalidateMemoryGraph();
    },
  });
}

export function RememberDialog({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
  const { config } = useMemoryLabConfig();
  const { error } = useWorkspaceFeedback();
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [typeOverride, setTypeOverride] = useState<string | null>(null);
  const type = typeOverride ?? config.capture.defaultType;
  const inFlight = useRef(false);
  const createMemory = useCreateMemory(() => {
    setContent("");
    setTags("");
    onOpenChange(false);
  });

  async function remember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || createMemory.isPending) {
      return;
    }
    inFlight.current = true;
    try {
      await createMemory.mutateAsync({ content, tags: parseTags(tags), type });
    } catch {
      // Reported through onError.
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remember</DialogTitle>
          <DialogDescription>
            Save a fact, decision, preference, or insight.
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-3.5" onSubmit={remember}>
          {error ? <ErrorBanner message={error} /> : null}
          <div className="grid gap-1.5">
            <Label htmlFor="content">Memory</Label>
            <Textarea
              id="content"
              onChange={(event) => setContent(event.target.value)}
              placeholder="Save a fact, preference, decision, episode, or insight."
              required
              value={content}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="type">Type</Label>
              <NativeSelect
                id="type"
                onChange={(event) => setTypeOverride(event.target.value)}
                value={type}
              >
                {MEMORY_TYPES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tags">Tags</Label>
              <Input
                id="tags"
                onChange={(event) => setTags(event.target.value)}
                placeholder="work, project"
                value={tags}
              />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button
              disabled={createMemory.isPending || !content.trim()}
              type="submit"
            >
              Save memory
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
