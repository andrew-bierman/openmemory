import { cn, Skeleton } from "@openmemory/ui";
import type { ReactNode } from "react";
import type { LoadState } from "./load-state";

/**
 * Inline value that shows `children` only once `state` is `ready`: a skeleton
 * while loading, `—` when the value is unavailable. Built from spans because
 * the `div`-based Skeleton is invalid inside `p`; the wrapper keeps the text's
 * line height so nothing shifts when the value arrives.
 */
export function PendingValue({
  children,
  className,
  state,
}: Readonly<{
  children: ReactNode;
  /** Skeleton width, e.g. `w-12`. */
  className?: string;
  state: LoadState;
}>) {
  if (state === "ready") {
    return children;
  }
  const isLoading = state === "loading";
  return (
    <span className="relative inline-block" data-load-state={state}>
      {isLoading ? (
        <span
          aria-hidden="true"
          className={cn(
            "inline-block h-[0.75em] w-8 max-w-full animate-pulse rounded-sm bg-muted-foreground/20",
            className,
          )}
        />
      ) : (
        <span aria-hidden="true">—</span>
      )}
      <span className="sr-only">{isLoading ? "Loading" : "Unavailable"}</span>
    </span>
  );
}

/** Block placeholder for a list or chart whose data is still loading. */
export function PendingBlock({
  className,
  count = 1,
  label,
}: Readonly<{ className: string; count?: number; label: string }>) {
  return (
    <div
      aria-busy="true"
      className="relative grid min-w-0 gap-2.5"
      data-load-state="loading"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          aria-hidden="true"
          className={cn("w-full", className)}
          key={index}
        />
      ))}
    </div>
  );
}
