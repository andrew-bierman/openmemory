import type { Lens } from "@openmemory/client";
import { MEMORY_TYPES } from "@openmemory/core";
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
  Switch,
} from "@openmemory/ui";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type FormEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { formatError, formatMemoryCount } from "../../lib/format";
import { BRAIN_MEMORY_PAGE_QUERY } from "../brain/use-brain-graph-data";
import { useMemoryPages, useWorkspaceInvalidation } from "../workspace/queries";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import {
  BLANK_LENS,
  draftToInput,
  holdsEverything,
  type LensDraft,
  lensIdFromName,
  lensLabel,
  lensToDraft,
  rankTags,
} from "./lens-model";
import { LENS_STARTERS, type LensStarter } from "./lens-starters";
import { finishTagDraft } from "./tag-draft";
import { TagPicker } from "./tag-picker";
import { useSwitchLens } from "./use-switch-lens";

const NAME_MAX = 120;
const DESCRIPTION_MAX = 500;
const PREVIEW_DELAY_MS = 300;
const CHECKBOX_CLASS =
  "mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary";

type DialogProps = Readonly<{
  onCloseAutoFocus: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}>;

type LensRules = Pick<
  LensDraft,
  "consolidated" | "excludeTags" | "includeTags" | "match" | "types"
>;

/**
 * Closing would not stop the request, and its answer would then act on whatever
 * dialog or lens came next.
 */
function keepOpenWhile(
  isPending: boolean,
  onOpenChange: (open: boolean) => void,
) {
  return (open: boolean) => {
    if (!isPending) {
      onOpenChange(open);
    }
  };
}

/** The rules as they were a moment ago, so typing does not ask on every key. */
function useSettled(rules: string) {
  const [settled, setSettled] = useState(rules);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(rules), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [rules]);
  return settled;
}

function usePreview(rules: LensRules, lensId: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  const current = JSON.stringify(rules);
  const settled = useSettled(current);
  const query = useQuery({
    enabled: canQueryTenant,
    placeholderData: keepPreviousData,
    queryKey: workspaceKeys.lensPreview(queryScope, lensId, settled),
    queryFn: ({ signal }) =>
      api.previewLens(
        { ...(JSON.parse(settled) as LensRules), id: lensId },
        { signal },
      ),
  });
  return {
    ...query,
    isCounting:
      query.isPending || query.isPlaceholderData || settled !== current,
  };
}

/** `null` while the count is not known yet. */
function previewSummary(total: number | null) {
  if (total === null) {
    return "Counting…";
  }
  return total === 0
    ? "Holds no memories yet"
    : `Holds ${formatMemoryCount(total, false)}`;
}

const LensPreviewPanel = memo(function LensPreviewPanel({
  lensId,
  rules,
}: Readonly<{ lensId: string | undefined; rules: LensRules }>) {
  const preview = usePreview(rules, lensId);
  const { data, error, isCounting } = preview;
  const failed = error !== null && !isCounting;
  return (
    <section
      aria-busy={isCounting}
      aria-label="Preview"
      className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 p-3"
      data-testid="lens-preview"
    >
      <p
        aria-live="polite"
        className="m-0 text-xs font-medium text-foreground tabular-nums"
      >
        {failed ? (
          <span className="text-destructive">
            Couldn’t preview: {formatError(error)}
          </span>
        ) : (
          previewSummary(isCounting ? null : (data?.total ?? 0))
        )}
      </p>
      {failed ? (
        <Button
          className="justify-self-start"
          onClick={() => void preview.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry
        </Button>
      ) : null}
      {!error && data && data.sample.length > 0 ? (
        <ul
          className={`m-0 grid max-h-40 list-none gap-1 overflow-y-auto p-0 text-xs text-muted-foreground ${isCounting ? "opacity-60" : ""}`}
        >
          {data.sample.map((memory) => (
            <li className="truncate" key={memory.id}>
              {memory.content}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
});

function useSaveLens(lens: Lens | undefined, onSaved: () => void) {
  const { api, queryScope } = useWorkspace();
  const queryClient = useQueryClient();
  const switchLens = useSwitchLens();
  const { invalidateLens } = useWorkspaceInvalidation();
  const queryKey = workspaceKeys.lenses(queryScope);
  return useMutation({
    mutationFn: async (draft: LensDraft) => {
      const id = lens?.id ?? lensIdFromName(draft.name);
      // Saving replaces whatever has this id, so look right before.
      const { lenses } = await api.listLenses();
      const exists = lenses.some((item) => item.id === id);
      if (!lens && exists) {
        throw new Error(`The id “${id}” is taken. Choose another name.`);
      }
      if (lens && !exists) {
        throw new Error("This lens was deleted elsewhere. Nothing was saved.");
      }
      return api.saveLens(id, draftToInput(draft));
    },
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Lens[]>(queryKey, (lenses = []) =>
        lens
          ? lenses.map((item) => (item.id === saved.id ? saved : item))
          : [...lenses, saved],
      );
      // Before the switch, so a new lens is read once and not twice.
      void invalidateLens(saved.id);
      onSaved();
      if (!lens) {
        await switchLens(saved.id);
      }
      toast.success(
        lens
          ? `Saved ${lensLabel(saved)}`
          : `Reading through ${lensLabel(saved)}`,
      );
    },
  });
}

const StarterPicker = memo(function StarterPicker({
  onPick,
  picked,
}: Readonly<{
  onPick: (starter: LensStarter) => void;
  picked: LensStarter | null;
}>) {
  return (
    <fieldset
      aria-label="Start from"
      className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
    >
      {LENS_STARTERS.map((starter) => (
        <Button
          aria-pressed={picked === starter}
          className="h-10 sm:h-8 aria-pressed:border-primary"
          key={starter.label}
          onClick={() => onPick(starter)}
          size="sm"
          type="button"
          variant="outline"
        >
          {starter.label}
        </Button>
      ))}
    </fieldset>
  );
});

function CheckRow({
  checked,
  children,
  id,
  onChange,
}: Readonly<{
  checked: boolean;
  children: React.ReactNode;
  id: string;
  onChange: (checked: boolean) => void;
}>) {
  return (
    <div className="flex items-start gap-2 text-sm">
      <input
        checked={checked}
        className={CHECKBOX_CLASS}
        id={id}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <label htmlFor={id}>{children}</label>
    </div>
  );
}

const RuleFields = memo(function RuleFields({
  excludeTags,
  hints,
  includeTags,
  onChange,
  types,
}: Readonly<{
  excludeTags: readonly string[];
  hints: readonly string[];
  includeTags: readonly string[];
  onChange: (patch: Partial<LensDraft>) => void;
  types: readonly LensDraft["types"][number][];
}>) {
  const { memories } = useMemoryPages(BRAIN_MEMORY_PAGE_QUERY, {
    ignoreLens: true,
  });
  const suggestions = useMemo(
    () => rankTags(memories, hints),
    [hints, memories],
  );
  const handleIncludeChange = useCallback(
    (nextIncludeTags: string[]) => onChange({ includeTags: nextIncludeTags }),
    [onChange],
  );
  const handleExcludeChange = useCallback(
    (nextExcludeTags: string[]) => onChange({ excludeTags: nextExcludeTags }),
    [onChange],
  );
  return (
    <>
      <TagPicker
        hint="A memory needs at least one of these."
        id="lens-include"
        label="With any of these tags"
        onChange={handleIncludeChange}
        suggestions={suggestions}
        value={includeTags}
      />
      <TagPicker
        hint="A memory with one of these stays out."
        id="lens-exclude"
        label="Without these tags"
        onChange={handleExcludeChange}
        suggestions={NO_HINTS}
        value={excludeTags}
      />
      <fieldset className="m-0 grid min-w-0 gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-sm font-medium">
          Types <span className="text-muted-foreground">(none means all)</span>
        </legend>
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
          {MEMORY_TYPES.map((type) => (
            <CheckRow
              checked={types.includes(type)}
              id={`lens-type-${type}`}
              key={type}
              onChange={(checked) =>
                onChange({
                  types: checked
                    ? [...types, type]
                    : types.filter((item) => item !== type),
                })
              }
            >
              {type}
            </CheckRow>
          ))}
        </div>
      </fieldset>
    </>
  );
});

const NameField = memo(function NameField({
  id,
  isNew,
  name,
  onChange,
}: Readonly<{
  id: string;
  isNew: boolean;
  name: string;
  onChange: (name: string) => void;
}>) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor="lens-name">Name</Label>
      <Input
        aria-describedby="lens-id"
        autoComplete="off"
        className="h-10 sm:h-9"
        id="lens-name"
        maxLength={NAME_MAX}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Coding"
        value={name}
      />
      <p
        className="m-0 text-xs wrap-anywhere text-muted-foreground"
        id="lens-id"
      >
        {id ? (
          <>
            Id: <code>{id}</code>
            {isNew ? ". It cannot change after saving." : null}
          </>
        ) : (
          "The id for links and agents comes from the name."
        )}
      </p>
    </div>
  );
});

/** A lens without a rule holds every memory, so saving one takes a tick. */
const EverythingNotice = memo(function EverythingNotice({
  accepted,
  onAccept,
}: Readonly<{ accepted: boolean; onAccept: (accepted: boolean) => void }>) {
  return (
    <div
      className="grid gap-2 rounded-lg border border-border p-3 text-sm"
      data-testid="lens-everything"
    >
      <p className="m-0">
        With no rule, this lens holds everything. Add a tag or a type to narrow
        it.
      </p>
      <CheckRow checked={accepted} id="lens-accept-all" onChange={onAccept}>
        Save a lens that holds everything
      </CheckRow>
    </div>
  );
});

/** Creates a lens, or edits `lens`. `consolidated` presets a new one. */
export function LensFormDialog({
  consolidated = false,
  lens,
  onCloseAutoFocus,
  onOpenChange,
  open,
}: DialogProps & Readonly<{ consolidated?: boolean; lens?: Lens }>) {
  const [draft, setDraft] = useState<LensDraft>(() =>
    lens ? lensToDraft(lens) : { ...BLANK_LENS, consolidated },
  );
  const [starter, setStarter] = useState<LensStarter | null>(null);
  const [acceptsAll, setAcceptsAll] = useState(false);
  const save = useSaveLens(lens, () => onOpenChange(false));
  const { isPending, reset } = save;
  const everything = holdsEverything(draft);
  const id = lens?.id ?? lensIdFromName(draft.name);
  const canSave = id !== "" && (!everything || acceptsAll) && !isPending;

  const change = useCallback(
    (patch: Partial<LensDraft>) => {
      // A reset would let go of the running save and allow a second one.
      if (isPending) {
        return;
      }
      setDraft((previous) => ({ ...previous, ...patch }));
      setAcceptsAll(false);
      reset();
    },
    [isPending, reset],
  );
  const handlePickStarter = useCallback(
    (next: LensStarter) => {
      setStarter(next);
      change({ description: next.description, name: next.name });
    },
    [change],
  );
  const handleNameChange = useCallback(
    (name: string) => change({ name }),
    [change],
  );
  const previewRules = useMemo<LensRules>(
    () => ({
      consolidated: draft.consolidated,
      excludeTags: draft.excludeTags,
      includeTags: draft.includeTags,
      match: draft.match,
      types: draft.types,
    }),
    [
      draft.consolidated,
      draft.excludeTags,
      draft.includeTags,
      draft.match,
      draft.types,
    ],
  );
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (canSave) {
      save.mutate(draft);
    }
  };

  return (
    <Dialog onOpenChange={keepOpenWhile(isPending, onOpenChange)} open={open}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <form className="grid min-w-0 gap-4" noValidate onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{lens ? "Edit lens" : "New lens"}</DialogTitle>
            <DialogDescription>
              A lens shows part of your memories. It never changes them.
            </DialogDescription>
          </DialogHeader>
          <fieldset
            className="m-0 grid min-w-0 gap-4 border-0 p-0"
            disabled={isPending}
          >
            {lens ? null : (
              <StarterPicker onPick={handlePickStarter} picked={starter} />
            )}
            <NameField
              id={id}
              isNew={!lens}
              name={draft.name}
              onChange={handleNameChange}
            />
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="lens-description">Description (optional)</Label>
              <Input
                autoComplete="off"
                className="h-10 sm:h-9"
                id="lens-description"
                maxLength={DESCRIPTION_MAX}
                onChange={(event) =>
                  change({ description: event.target.value })
                }
                value={draft.description}
              />
            </div>
            <CheckRow
              checked={draft.match === "assigned"}
              id="lens-assigned"
              onChange={(checked) =>
                change({ match: checked ? "assigned" : "any" })
              }
            >
              Only memories I put in by hand
            </CheckRow>
            {draft.match === "any" ? (
              <RuleFields
                excludeTags={draft.excludeTags}
                hints={starter?.hints ?? NO_HINTS}
                includeTags={draft.includeTags}
                onChange={change}
                types={draft.types}
              />
            ) : null}
            <div className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 gap-1">
                <Label htmlFor="lens-consolidated">
                  Hide what dreaming found redundant
                </Label>
                <p
                  className="m-0 text-xs text-muted-foreground"
                  id="lens-consolidated-hint"
                >
                  Hidden memories stay stored. Turn this off to see them again.
                </p>
              </div>
              <Switch
                aria-describedby="lens-consolidated-hint"
                checked={draft.consolidated}
                id="lens-consolidated"
                onCheckedChange={(consolidated) => change({ consolidated })}
              />
            </div>
            <LensPreviewPanel lensId={lens?.id} rules={previewRules} />
            {everything ? (
              <EverythingNotice
                accepted={acceptsAll}
                onAccept={setAcceptsAll}
              />
            ) : null}
          </fieldset>
          {save.error ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {formatError(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={save.isPending} type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={!canSave} onClick={finishTagDraft} type="submit">
              {save.isPending ? "Saving…" : lens ? "Save lens" : "Create lens"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const NO_HINTS: readonly string[] = [];

export function DeleteLensDialog({
  lens,
  onCloseAutoFocus,
  onOpenChange,
  open,
}: DialogProps & Readonly<{ lens: Lens }>) {
  const { api, lensId, queryScope } = useWorkspace();
  const queryClient = useQueryClient();
  const switchLens = useSwitchLens();
  const { invalidateLens } = useWorkspaceInvalidation();
  const remove = useMutation({
    mutationFn: () => api.deleteLens(lens.id),
    onSuccess: async () => {
      onOpenChange(false);
      // Leave first, or the page would call the lens missing.
      if (lensId === lens.id) {
        await switchLens(null);
      }
      queryClient.setQueryData<Lens[]>(
        workspaceKeys.lenses(queryScope),
        (lenses) => lenses?.filter((item) => item.id !== lens.id),
      );
      toast.success(`Deleted ${lensLabel(lens)}. Your memories are unchanged.`);
      void invalidateLens(lens.id);
    },
  });
  return (
    <Dialog
      onOpenChange={keepOpenWhile(remove.isPending, onOpenChange)}
      open={open}
    >
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Delete “{lensLabel(lens)}”?</DialogTitle>
          <DialogDescription>
            No memory is deleted. Only the lens and its hand-picked list go
            away, and agents connected through it stop working.
          </DialogDescription>
        </DialogHeader>
        {remove.error ? (
          <p className="m-0 text-sm text-destructive" role="alert">
            {formatError(remove.error)}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button disabled={remove.isPending} type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            type="button"
            variant="destructive"
          >
            {remove.isPending ? "Deleting…" : "Delete lens"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
