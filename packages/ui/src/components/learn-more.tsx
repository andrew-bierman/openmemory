import { Info } from "lucide-react";
import type * as React from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

export type LearnMoreProps = Readonly<{
  children: React.ReactNode;
  className?: string;
  /** One-line summary shown under the dialog title. */
  description?: React.ReactNode;
  /** Accessible trigger label; defaults to "Learn more about {title}". */
  label?: string;
  title: string;
  /** Show only the info icon instead of the "Learn more" text button. */
  iconOnly?: boolean;
}>;

/**
 * Progressive disclosure for explanatory prose: a small "Learn more" trigger
 * that opens a dialog, keeping long copy out of the page by default.
 */
export function LearnMore({
  children,
  className,
  description,
  iconOnly = false,
  label,
  title,
}: LearnMoreProps) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          aria-label={label ?? `Learn more about ${title}`}
          className={cn(
            iconOnly
              ? "size-8 text-muted-foreground hover:text-foreground"
              : "h-8 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground",
            className,
          )}
          size={iconOnly ? "icon" : "sm"}
          type="button"
          variant="ghost"
        >
          <Info aria-hidden="true" className="size-3.5" />
          {iconOnly ? null : <span>Learn more</span>}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <div className="grid gap-3 text-sm leading-relaxed text-muted-foreground">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
