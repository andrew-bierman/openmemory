import {
  CreateMemorySchema,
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
import { toast } from "sonner";
import { formatError, parseTags } from "../../lib/format";
import { firstFieldError } from "../../lib/form-errors";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { ErrorBanner } from "./error-banner";
import { useWorkspaceInvalidation } from "./queries";
import { useWorkspace, useWorkspaceFeedback } from "./workspace-context";

const contentSchema = CreateMemorySchema.shape.content;
const tagsSchema = CreateMemorySchema.shape.tags.removeDefault();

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
  const createMemory = useCreateMemory(() => onOpenChange(false));
  const defaultType: MemoryType = config.capture.defaultType;
  const form = useForm({
    defaultValues: {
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
          content: value.content,
          tags: parseTags(value.tags),
          type: value.type,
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
