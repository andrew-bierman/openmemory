import type { CreateMemoryInput, Lens } from "@openmemory/client";
import {
  CreateMemoryFieldsSchema,
  type MemoryType,
  MemoryTypeSchema,
} from "@openmemory/core";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type KeyboardEvent, memo } from "react";
import { toast } from "sonner";
import { formatError, parseTags } from "../../lib/format";
import { firstFieldError } from "../../lib/form-errors";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { lensLabel } from "../lenses/lens-model";
import { useActiveLens } from "../lenses/lens-queries";
import { ErrorBanner } from "./error-banner";
import { useWorkspaceInvalidation } from "./queries";
import {
  isRememberSubmitShortcut,
  removeRememberTag,
  summarizeRememberDraft,
} from "./remember-model";
import { useWorkspace, useWorkspaceFeedback } from "./workspace-context";

const contentSchema = CreateMemoryFieldsSchema.shape.content;
const tagsSchema = CreateMemoryFieldsSchema.shape.tags.removeDefault();
const MAX_PREVIEW_TAGS = 8;

function validateContent(value: string) {
  if (!value.trim()) {
    return "Write something to remember.";
  }
  const result = contentSchema.safeParse(value);
  return result.success ? undefined : result.error.issues[0]?.message;
}

function validateTags(value: string) {
  const result = tagsSchema.safeParse(parseTags(value));
  return result.success
    ? undefined
    : "Use up to 50 comma-separated tags, 80 characters each.";
}

function FieldError({ errors }: Readonly<{ errors: readonly unknown[] }>) {
  const message = firstFieldError(errors);
  return message ? (
    <p className="m-0 text-xs text-destructive" role="alert">
      {message}
    </p>
  ) : null;
}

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
  // The memory is stored by now, so a failure here must not read as a lost one.
  const putInLens = async (memoryId: string, lens: Lens) => {
    try {
      const { notFound } = await api.assignLensMemories(lens.id, {
        include: [memoryId],
      });
      if (notFound.includes(memoryId)) {
        throw new Error("The memory was removed in the meantime.");
      }
      toast.success(`Memory saved in “${lensLabel(lens)}”`);
    } catch (caught) {
      toast.error(`Memory saved, but it is not in “${lensLabel(lens)}”`, {
        action: {
          label: "Try again",
          onClick: () => void putInLens(memoryId, lens),
        },
        description: formatError(caught),
        duration: Number.POSITIVE_INFINITY,
      });
    }
    void invalidateMemoryGraph();
  };
  return useMutation({
    mutationFn: ({ input }: { input: CreateMemoryInput; lens: Lens | null }) =>
      api.createMemory(input),
    onError: (caught) => {
      const message = formatError(caught);
      setError(message);
      toast.error(message);
    },
    onMutate: () => setError(null),
    onSuccess: (memory, { lens }) => {
      onSaved();
      if (lens) {
        // Not awaited: the form resets once this returns, and by then the
        // next memory may be half typed. It reports its own outcome.
        void putInLens(memory.id, lens);
        return;
      }
      toast.success("Memory saved");
      void invalidateMemoryGraph();
    },
  });
}

function TagPreviewList({
  onRemove,
  tags,
}: Readonly<{
  onRemove: (tag: string) => void;
  tags: readonly string[];
}>) {
  if (tags.length === 0) {
    return null;
  }
  const shown = tags.slice(0, MAX_PREVIEW_TAGS);
  const extra = tags.length - shown.length;
  return (
    <div
      aria-label="Parsed tags"
      className="flex flex-wrap items-center gap-1 pt-0.5"
    >
      {shown.map((tag) => (
        <button
          aria-label={`Remove tag ${tag}`}
          className="inline-flex max-w-40 cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-foreground transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          key={tag}
          onClick={() => onRemove(tag)}
          type="button"
        >
          <span className="truncate">#{tag}</span>
          <X aria-hidden="true" className="size-2.5 shrink-0" />
        </button>
      ))}
      {extra > 0 ? (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          +{extra} more
        </span>
      ) : null}
    </div>
  );
}

/** Mounted only while the dialog is open so idle routes skip form setup. */
function RememberDialogBody({
  onOpenChange,
}: Readonly<{ onOpenChange: (open: boolean) => void }>) {
  const { config } = useMemoryLabConfig();
  const { error } = useWorkspaceFeedback();
  const { lens } = useActiveLens();
  const createMemory = useCreateMemory(() => onOpenChange(false));
  const defaultType: MemoryType = config.capture.defaultType;
  const form = useForm({
    defaultValues: {
      addToLens: true,
      content: "",
      tags: "",
      type: defaultType,
    },
    onSubmit: async ({ formApi, value }) => {
      if (createMemory.isPending) {
        return;
      }
      try {
        await createMemory.mutateAsync({
          input: {
            content: value.content,
            tags: parseTags(value.tags),
            type: value.type,
          },
          lens: value.addToLens ? lens : null,
        });
        formApi.reset();
      } catch {
        // Reported through onError.
      }
    },
  });

  const handleShortcutKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (!isRememberSubmitShortcut(event)) {
      return;
    }
    event.preventDefault();
    if (!createMemory.isPending && form.state.values.content.trim()) {
      void form.handleSubmit();
    }
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Remember</DialogTitle>
        <DialogDescription>
          Save a fact, decision, preference, or insight.
        </DialogDescription>
      </DialogHeader>
      <form
        className="flex flex-col gap-3.5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void form.handleSubmit();
        }}
      >
        {error ? <ErrorBanner message={error} /> : null}
        <form.Field
          name="content"
          validators={{ onSubmit: ({ value }) => validateContent(value) }}
        >
          {(field) => {
            const draft = summarizeRememberDraft(field.state.value, "");
            return (
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="content">Memory</Label>
                  {draft.chars > 0 ? (
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {draft.chars.toLocaleString("en-US")} chars · ~
                      {draft.approxTokens.toLocaleString("en-US")} tok
                    </span>
                  ) : null}
                </div>
                <Textarea
                  aria-invalid={field.state.meta.errors.length > 0}
                  id="content"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onKeyDown={handleShortcutKeyDown}
                  placeholder="We deploy on Fridays only after the smoke suite passes."
                  value={field.state.value}
                />
                <FieldError errors={field.state.meta.errors} />
              </div>
            );
          }}
        </form.Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field name="type">
            {(field) => (
              <div className="grid gap-1.5">
                <Label htmlFor="type">Type</Label>
                <Select
                  onValueChange={(next) => {
                    const parsed = MemoryTypeSchema.safeParse(next);
                    if (parsed.success) {
                      field.handleChange(parsed.data);
                    }
                  }}
                  value={field.state.value}
                >
                  <SelectTrigger className="h-10 sm:h-9" id="type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MEMORY_TYPES.map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </form.Field>
          <form.Field
            name="tags"
            validators={{ onChange: ({ value }) => validateTags(value) }}
          >
            {(field) => {
              const draft = summarizeRememberDraft("", field.state.value);
              return (
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="tags">Tags</Label>
                    {draft.tagCount > 0 ? (
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {draft.tagCount} {draft.tagCount === 1 ? "tag" : "tags"}
                      </span>
                    ) : null}
                  </div>
                  <Input
                    aria-invalid={field.state.meta.errors.length > 0}
                    className="h-10 sm:h-9"
                    id="tags"
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    onKeyDown={handleShortcutKeyDown}
                    placeholder="work, project"
                    value={field.state.value}
                  />
                  <TagPreviewList
                    onRemove={(tag) =>
                      field.handleChange(
                        removeRememberTag(field.state.value, tag),
                      )
                    }
                    tags={draft.tags}
                  />
                  <FieldError errors={field.state.meta.errors} />
                </div>
              );
            }}
          </form.Field>
        </div>
        {lens ? (
          <form.Field name="addToLens">
            {(field) => (
              <div className="flex min-w-0 items-start gap-2 text-sm">
                <input
                  checked={field.state.value}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
                  id="remember-lens"
                  onChange={(event) => field.handleChange(event.target.checked)}
                  type="checkbox"
                />
                <label
                  className="min-w-0 wrap-anywhere"
                  htmlFor="remember-lens"
                >
                  Also put it in “{lensLabel(lens)}”
                </label>
              </div>
            )}
          </form.Field>
        ) : null}
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="hidden text-[11px] text-muted-foreground sm:inline">
            <kbd className="rounded border border-border px-1">⌘</kbd>/
            <kbd className="rounded border border-border px-1">Ctrl</kbd>+
            <kbd className="rounded border border-border px-1">↵</kbd> to save
          </span>
          <div className="flex w-full justify-end gap-2 sm:w-auto">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <form.Subscribe
              selector={(state) => [state.values.content, state.isSubmitting]}
            >
              {([content, isSubmitting]) => (
                <Button
                  disabled={
                    Boolean(isSubmitting) ||
                    createMemory.isPending ||
                    !String(content).trim()
                  }
                  type="submit"
                >
                  Save memory
                </Button>
              )}
            </form.Subscribe>
          </div>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

export const RememberDialog = memo(function RememberDialog({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {open ? <RememberDialogBody onOpenChange={onOpenChange} /> : null}
    </Dialog>
  );
});
