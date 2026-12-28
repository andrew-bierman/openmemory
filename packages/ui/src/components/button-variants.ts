import { cva } from "class-variance-authority";

// The leading `_` (a space) in `_h-`/`_w-` keeps lucide's own class names, such
// as `lucide-arrow-right`, from reading as a size utility.
export const buttonVariants = cva(
  "inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-transparent px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg:not([class*='size-']):not([class*='_h-'])]:h-4 [&_svg:not([class*='size-']):not([class*='_w-'])]:w-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline:
          "border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
        ghost: "text-foreground hover:bg-accent hover:text-accent-foreground",
      },
      size: {
        default: "h-9 px-3 pointer-coarse:h-10",
        sm: "h-8 px-2.5 pointer-coarse:h-10",
        icon: "h-9 w-9 px-0 pointer-coarse:size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);
