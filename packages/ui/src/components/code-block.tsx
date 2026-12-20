import { Check, Copy, X } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useState } from "react";
import { cn } from "../lib/utils";
import { Badge } from "./badge";
import { Button } from "./button";

type CopyState = "idle" | "copied" | "failed";

const COPY_FEEDBACK_MS = 1800;

export type CodeBlockProps = Omit<
  React.ComponentProps<"figure">,
  "children"
> & {
  code: string;
  copyLabel?: string;
  filename?: string;
  language?: string;
};

function useCopyToClipboard(text: string) {
  const [state, setState] = useState<CopyState>("idle");
  useEffect(() => {
    if (state === "idle") {
      return undefined;
    }
    const timer = window.setTimeout(() => setState("idle"), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }, [text]);
  return { copy, state };
}

const COPY_ICONS = { copied: Check, failed: X, idle: Copy } as const;

/**
 * AI Elements-style code block: a muted header with an optional filename and
 * language badge, a one-click copy button, and a horizontally scrollable body.
 */
export function CodeBlock({
  className,
  code,
  copyLabel = "Copy",
  filename,
  language,
  ...props
}: CodeBlockProps) {
  const { copy, state } = useCopyToClipboard(code);
  const Icon = COPY_ICONS[state];
  const statusText =
    state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "";
  return (
    <figure
      className={cn(
        "m-0 min-w-0 max-w-full overflow-hidden rounded-md border border-border bg-muted/40",
        className,
      )}
      {...props}
    >
      <figcaption className="flex min-w-0 items-center justify-between gap-2 border-b border-border bg-muted px-2.5 py-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {filename ? (
            <span className="truncate font-mono text-xs text-muted-foreground">
              {filename}
            </span>
          ) : null}
          {language ? <Badge variant="outline">{language}</Badge> : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            aria-live="polite"
            className="text-xs text-muted-foreground"
            role="status"
          >
            {statusText}
          </span>
          <Button
            aria-label={copyLabel}
            className="h-7 w-7"
            onClick={() => void copy()}
            size="icon"
            title={copyLabel}
            type="button"
            variant="ghost"
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
        </span>
      </figcaption>
      <pre className="m-0 min-w-0 max-w-full overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </figure>
  );
}
