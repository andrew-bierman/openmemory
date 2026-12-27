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
import type { CreateMemoryInput, Lens } from "@openmemory/client";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { formatError, parseTags } from "../../lib/format";
import { firstFieldError } from "../../lib/form-errors";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { lensLabel } from "../lenses/lens-model";
import { useActiveLens } from "../lenses/lens-queries";
import { ErrorBanner } from "./error-banner";
import { useWorkspaceInvalidation } from "./queries";
import { useWorkspace, useWorkspaceFeedback } from "./workspace-context";

const contentSchema = CreateMemoryFieldsSchema.shape.content;
const tagsSchema = CreateMemoryFieldsSchema.shape.tags.removeDefault();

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

export function RememberDialog({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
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

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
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
            {(field) => (
              <div className="grid gap-1.5">
                <Label htmlFor="content">Memory</Label>
                <Textarea
                  aria-invalid={field.state.meta.errors.length > 0}
                  id="content"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="We deploy on Fridays only after the smoke suite passes."
                  value={field.state.value}
                />
                <FieldError errors={field.state.meta.errors} />
              </div>
            )}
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
              {(field) => (
                <div className="grid gap-1.5">
                  <Label htmlFor="tags">Tags</Label>
                  <Input
                    aria-invalid={field.state.meta.errors.length > 0}
                    className="h-10 sm:h-9"
                    id="tags"
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="work, project"
                    value={field.state.value}
                  />
                  <FieldError errors={field.state.meta.errors} />
                </div>
              )}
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
                    onChange={(event) =>
                      field.handleChange(event.target.checked)
                    }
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
          <DialogFooter>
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
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
