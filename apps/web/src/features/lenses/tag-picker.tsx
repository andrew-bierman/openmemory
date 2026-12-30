import { Badge, Input, Label } from "@openmemory/ui";
import { Plus, X } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { parseTags } from "../../lib/format";
import { filterTagSuggestions, mergeUniqueTags } from "./lens-model";
import { keepTagDraftFocus } from "./tag-draft";

const MAX_SUGGESTIONS = 8;
const MAX_TAGS = 50;
const MAX_TAG_LENGTH = 80;

/** Tags typed or picked from the person's own, each removable. */
export const TagPicker = memo(function TagPicker({
  hint,
  id,
  label,
  onChange,
  suggestions,
  value,
}: Readonly<{
  hint: string;
  id: string;
  label: string;
  onChange: (tags: string[]) => void;
  suggestions: readonly string[];
  value: readonly string[];
}>) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = rootRef.current?.closest("form");
    form?.addEventListener("mousedown", keepTagDraftFocus);
    return () => form?.removeEventListener("mousedown", keepTagDraftFocus);
  }, []);

  const offered = useMemo(
    () => filterTagSuggestions(suggestions, value, draft, MAX_SUGGESTIONS),
    [draft, suggestions, value],
  );

  const add = (tags: readonly string[]) => {
    const next = mergeUniqueTags(value, tags);
    if (next.length > MAX_TAGS || next.some((t) => t.length > MAX_TAG_LENGTH)) {
      setError(
        `Use up to ${MAX_TAGS} tags, ${MAX_TAG_LENGTH} characters each.`,
      );
      return;
    }
    setError(null);
    setDraft("");
    if (next.length > value.length) {
      onChange(next);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that confirms an input-method choice is not ours to take.
    if (event.nativeEvent.isComposing) {
      return;
    }
    if ((event.key === "Enter" || event.key === ",") && draft.trim()) {
      event.preventDefault();
      add(parseTags(draft));
    } else if (event.key === "Backspace" && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  // A tag typed without Enter still counts once the person moves on, but not
  // when they move to a suggestion of this field.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget) && draft.trim()) {
      add(parseTags(draft));
    }
  };

  return (
    <div className="grid min-w-0 gap-1.5" onBlur={onBlur} ref={rootRef}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {value.length > 0 ? (
          <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
            <span>
              {value.length}/{MAX_TAGS}
            </span>
            {value.length >= 2 ? (
              <button
                aria-label="Clear tag selection"
                className="cursor-pointer rounded-sm border-0 bg-transparent p-0 text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  onChange([]);
                  inputRef.current?.focus();
                }}
                type="button"
              >
                Clear
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {value.length > 0 ? (
        <ul
          aria-label={`${label}: chosen tags`}
          className="m-0 flex min-w-0 list-none flex-wrap gap-1.5 p-0"
        >
          {value.map((tag) => (
            <li className="min-w-0 max-w-full" key={tag}>
              <Badge className="max-w-full gap-1 pr-1" variant="secondary">
                <span className="truncate">{tag}</span>
                <button
                  aria-label={`Remove ${tag}`}
                  className="inline-flex size-5 pointer-coarse:size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-inherit hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    onChange(value.filter((item) => item !== tag));
                    inputRef.current?.focus();
                  }}
                  type="button"
                >
                  <X aria-hidden="true" className="size-3 shrink-0" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      <Input
        aria-describedby={`${id}-hint`}
        aria-invalid={error !== null}
        autoComplete="off"
        className="h-10 sm:h-9"
        data-tag-draft
        id={id}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Type a tag, then Enter"
        ref={inputRef}
        value={draft}
      />
      <p className="m-0 text-xs text-muted-foreground" id={`${id}-hint`}>
        {hint}
      </p>
      {error ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {offered.length > 0 ? (
        <fieldset
          aria-label={`${label}: your tags`}
          className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
        >
          {offered.map((tag) => (
            <button
              aria-label={`Add ${tag}`}
              className="inline-flex min-h-7 pointer-coarse:min-h-10 max-w-full cursor-pointer items-center gap-1 rounded-md border border-dashed border-border bg-transparent px-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              key={tag}
              onClick={() => {
                add([tag]);
                inputRef.current?.focus();
              }}
              type="button"
            >
              <Plus aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">{tag}</span>
            </button>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
});
