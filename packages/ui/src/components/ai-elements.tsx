import { BookOpen, BrainCircuit, ChevronDown, Sparkles } from "lucide-react";
import type * as React from "react";
import { cn } from "../lib/utils";
import { Badge } from "./badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible";

const DISCLOSURE_TRIGGER_CLASS =
  "group flex min-h-8 pointer-coarse:min-h-10 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const CHEVRON_CLASS =
  "ml-auto h-3.5 w-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180";

export type SourcesProps = Readonly<{
  children: React.ReactNode;
  className?: string;
  count: number;
  defaultOpen?: boolean;
}>;

/** Collapsible list of source citations backing an answer or context. */
export function Sources({
  children,
  className,
  count,
  defaultOpen = false,
}: SourcesProps) {
  return (
    <Collapsible className={cn("min-w-0", className)} defaultOpen={defaultOpen}>
      <CollapsibleTrigger className={DISCLOSURE_TRIGGER_CLASS}>
        <BookOpen aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>
          Used {count} {count === 1 ? "source" : "sources"}
        </span>
        <ChevronDown aria-hidden="true" className={CHEVRON_CLASS} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul
          aria-label="Sources"
          className="m-0 flex min-w-0 list-none flex-wrap gap-1.5 px-2 pt-1.5 pb-1"
        >
          {children}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

export type SourceChipProps = Readonly<{
  active?: boolean;
  children?: React.ReactNode;
  label: string;
  meta?: string;
  onClick?: () => void;
}>;

/** One clickable citation chip inside `<Sources>`. */
export function SourceChip({
  active = false,
  children,
  label,
  meta,
  onClick,
}: SourceChipProps) {
  return (
    <li className="flex min-w-0 max-w-full items-center gap-0.5">
      <button
        aria-pressed={onClick ? active : undefined}
        className={cn(
          "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active
            ? "border-primary bg-primary/10 text-foreground"
            : "border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
        )}
        disabled={!onClick}
        onClick={onClick}
        type="button"
      >
        <span className="truncate">{label}</span>
        {meta ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {meta}
          </span>
        ) : null}
      </button>
      {children}
    </li>
  );
}

export type ReasoningProps = Readonly<{
  children: React.ReactNode;
  className?: string;
  defaultOpen?: boolean;
  summary?: string;
  title?: string;
}>;

/** Collapsible reasoning / retrieval trace. */
export function Reasoning({
  children,
  className,
  defaultOpen = false,
  summary,
  title = "Reasoning",
}: ReasoningProps) {
  return (
    <Collapsible className={cn("min-w-0", className)} defaultOpen={defaultOpen}>
      <CollapsibleTrigger className={DISCLOSURE_TRIGGER_CLASS}>
        <BrainCircuit aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span className="shrink-0">{title}</span>
        {summary ? (
          <span className="min-w-0 truncate font-normal">{summary}</span>
        ) : null}
        <ChevronDown aria-hidden="true" className={CHEVRON_CLASS} />
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

export type SuggestionsProps = Readonly<{
  className?: string;
  items: readonly string[];
  label?: string;
  onSelect: (prompt: string) => void;
}>;

/** Wrapping row of quick-prompt pills. */
export function Suggestions({
  className,
  items,
  label = "Suggestions",
  onSelect,
}: SuggestionsProps) {
  return (
    <ul
      aria-label={label}
      className={cn(
        "m-0 flex min-w-0 list-none flex-wrap gap-1.5 p-0",
        className,
      )}
    >
      {items.map((item) => (
        <li key={item}>
          <button
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 pointer-coarse:min-h-10 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onSelect(item)}
            type="button"
          >
            <Sparkles
              aria-hidden="true"
              className="h-3 w-3 text-muted-foreground"
            />
            {item}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Small badge used for labelled numeric signals inside a trace. */
export function SignalBadge({
  label,
  value,
}: Readonly<{ label: string; value: string }>) {
  return (
    <Badge className="gap-1 font-normal" variant="outline">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </Badge>
  );
}
