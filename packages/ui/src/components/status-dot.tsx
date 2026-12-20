import type * as React from "react";
import { cn } from "../lib/utils";

export type StatusTone = "ok" | "warn" | "error" | "idle";

const TONE_CLASSES: Record<StatusTone, string> = {
  error: "bg-red-500",
  idle: "bg-muted-foreground/40",
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
};

export type StatusDotProps = React.ComponentProps<"span"> & {
  /** Screen-reader label; the dot itself is decorative without one. */
  label?: string;
  pulse?: boolean;
  tone: StatusTone;
};

/** Small colored status indicator (green ok, amber warn, red error). */
export function StatusDot({
  className,
  label,
  pulse = false,
  tone,
  ...props
}: StatusDotProps) {
  return (
    <span
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("relative inline-flex size-2 shrink-0", className)}
      data-tone={tone}
      role={label ? "img" : undefined}
      {...props}
    >
      {pulse ? (
        <span
          className={cn(
            "absolute inline-flex size-full animate-ping rounded-full opacity-60",
            TONE_CLASSES[tone],
          )}
        />
      ) : null}
      <span
        className={cn(
          "relative inline-flex size-2 rounded-full",
          TONE_CLASSES[tone],
        )}
      />
    </span>
  );
}
