import { Button } from "@openmemory/ui";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

/**
 * Reusable clipboard copy button with transient confirmation state.
 */
export function CopyTextButton({
  label,
  text,
}: Readonly<{
  label: string;
  text: string | undefined;
}>) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!text?.trim()) {
    return null;
  }

  async function handleCopy() {
    if (!text) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Copied to clipboard");
    } catch {
      toast.error("Couldn’t copy to clipboard");
    }
  }

  return (
    <Button
      aria-label={label}
      className="h-7 gap-1 px-2 text-xs text-muted-foreground"
      onClick={handleCopy}
      size="sm"
      type="button"
      variant="ghost"
    >
      {copied ? (
        <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
      ) : (
        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
      )}
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}
