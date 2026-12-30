import type { Memory } from "@openmemory/client";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Textarea,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { Pencil } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { firstFieldError } from "../../lib/form-errors";
import { ErrorBanner } from "../workspace/error-banner";
import { useWorkspaceFeedback } from "../workspace/workspace-context";
import {
  buildUpdateInput,
  draftFromMemory,
  isEditDirty,
  isMemoryEditable,
  type MemoryEditDraft,
  validateEditContent,
  validateEditImportance,
  validateEditTags,
} from "./memory-edit-model";
import { useUpdateMemory } from "./memory-queries";

function FieldError({
  errors,
  id,
}: Readonly<{ errors: readonly unknown[]; id: string }>) {
  const message = firstFieldError(errors);
  return message ? (
    <p className="m-0 text-xs text-destructive" id={id} role="alert">
      {message}
    </p>
  ) : null;
}

function MemoryEditForm({
  isPending,
  memory,
  onSubmit,
}: Readonly<{
  isPending: boolean;
  memory: Memory;
  onSubmit: (original: Memory, draft: MemoryEditDraft) => Promise<void>;
}>) {
  const { error } = useWorkspaceFeedback();
  const fieldId = useId();
  // A refetch while the dialog is open must not move what the edit is against.
  const [original] = useState(memory);
  const form = useForm({
    defaultValues: draftFromMemory(original),
    onSubmit: ({ value }) => onSubmit(original, value),
  });
  return (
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
      <fieldset
        className="m-0 grid min-w-0 gap-3.5 border-0 p-0"
        disabled={isPending}
      >
        <form.Field
          name="content"
          validators={{ onSubmit: ({ value }) => validateEditContent(value) }}
        >
          {(field) => (
            <div className="grid gap-1.5">
              <Label htmlFor={`${fieldId}-content`}>Memory</Label>
              <Textarea
                aria-describedby={`${fieldId}-content-error`}
                aria-invalid={field.state.meta.errors.length > 0}
                id={`${fieldId}-content`}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                value={field.state.value}
              />
              <FieldError
                errors={field.state.meta.errors}
                id={`${fieldId}-content-error`}
              />
            </div>
          )}
        </form.Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field
            name="tags"
            validators={{ onChange: ({ value }) => validateEditTags(value) }}
          >
            {(field) => (
              <div className="grid content-start gap-1.5">
                <Label htmlFor={`${fieldId}-tags`}>Tags</Label>
                <Input
                  aria-describedby={`${fieldId}-tags-error`}
                  aria-invalid={field.state.meta.errors.length > 0}
                  className="h-10 sm:h-9"
                  id={`${fieldId}-tags`}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="work, project"
                  value={field.state.value}
                />
                <FieldError
                  errors={field.state.meta.errors}
                  id={`${fieldId}-tags-error`}
                />
              </div>
            )}
          </form.Field>
          <form.Field
            name="importance"
            validators={{
              onChange: ({ value }) => validateEditImportance(value),
            }}
          >
            {(field) => (
              <div className="grid content-start gap-1.5">
                <Label htmlFor={`${fieldId}-importance`}>
                  Importance (0 to 1)
                </Label>
                <Input
                  aria-describedby={`${fieldId}-importance-error`}
                  aria-invalid={field.state.meta.errors.length > 0}
                  className="h-10 sm:h-9"
                  id={`${fieldId}-importance`}
                  inputMode="decimal"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="Unchanged"
                  value={field.state.value}
                />
                <FieldError
                  errors={field.state.meta.errors}
                  id={`${fieldId}-importance-error`}
                />
              </div>
            )}
          </form.Field>
        </div>
      </fieldset>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={isPending} type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <form.Subscribe selector={(state) => state.values}>
          {(draft) => (
            <Button
              disabled={
                isPending ||
                !draft.content.trim() ||
                !isEditDirty(original, draft)
              }
              type="submit"
            >
              {isPending ? "Saving…" : "Save changes"}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
}

/**
 * The Edit button of a memory and its dialog. Saving stores a new version that
 * supersedes this one, then hands its id to `onUpdated`.
 */
export function MemoryEditDialog({
  memory,
  onUpdated,
}: Readonly<{ memory: Memory; onUpdated: (id: string) => void }>) {
  const [open, setOpen] = useState(false);
  const { isPending, update } = useUpdateMemory();
  const { setError } = useWorkspaceFeedback();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const save = async (original: Memory, draft: MemoryEditDraft) => {
    const updated = await update(
      original.id,
      buildUpdateInput(original, draft, new Date()),
    );
    // After browser Back, do not pull the user to a memory they left.
    if (updated && mounted.current) {
      setOpen(false);
      onUpdated(updated.id);
    }
  };
  // An open dialog outlives a refetch that finds the memory superseded, so the
  // text being typed is not lost.
  const canEdit = isMemoryEditable(memory);
  if (!canEdit && !open) {
    return null;
  }
  return (
    <Dialog
      onOpenChange={(next) => {
        if (isPending) {
          return;
        }
        if (next) {
          // An older failure on the page is not about this edit.
          setError(null);
        }
        setOpen(next);
      }}
      open={open}
    >
      {canEdit ? (
        <DialogTrigger asChild>
          <Button size="sm" type="button" variant="outline">
            <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
            Edit
          </Button>
        </DialogTrigger>
      ) : null}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>
            Saving makes a new version. The old one stays in the version
            history. If this memory is shared with a workspace, that share ends
            and the new version has to be shared again.
          </DialogDescription>
        </DialogHeader>
        <MemoryEditForm isPending={isPending} memory={memory} onSubmit={save} />
      </DialogContent>
    </Dialog>
  );
}
