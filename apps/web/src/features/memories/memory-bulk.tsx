import { Button } from "@openmemory/ui";
import { Loader2, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** A row (or header) checkbox. The header one can show "some selected". */
export function SelectCheckbox({
  checked,
  indeterminate = false,
  label,
  onToggle,
}: Readonly<{
  checked: boolean;
  indeterminate?: boolean;
  label: string;
  onToggle: (shiftKey: boolean) => void;
}>) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);
  return (
    <input
      aria-label={label}
      checked={checked}
      className="size-4 cursor-pointer accent-primary pointer-coarse:size-5"
      onChange={() => undefined}
      onClick={(event) => onToggle(event.shiftKey)}
      ref={ref}
      type="checkbox"
    />
  );
}

/**
 * The bulk action bar. Forgetting is two steps (Forget, then Confirm) so a
 * stray click on a big selection cannot wipe memories.
 */
export function BulkActionBar({
  count,
  onClear,
  onForget,
}: Readonly<{
  count: number;
  onClear: () => void;
  onForget: () => Promise<void>;
}>) {
  // The confirmation belongs to the selection size it was asked for, so a
  // changed selection invalidates it without an effect.
  const [confirmingFor, setConfirmingFor] = useState<number | null>(null);
  const confirming = confirmingFor === count;
  const setConfirming = (next: boolean) =>
    setConfirmingFor(next ? count : null);
  const [busy, setBusy] = useState(false);
  if (count === 0) {
    return null;
  }
  const noun = count === 1 ? "memory" : "memories";
  const confirm = async () => {
    setBusy(true);
    try {
      await onForget();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border bg-accent/40 px-3.5 py-2"
      data-testid="bulk-action-bar"
      role="region"
      aria-label="Bulk actions"
    >
      <span
        aria-live="polite"
        className="text-xs font-medium tabular-nums text-foreground"
      >
        {count.toLocaleString("en-US")} {noun} selected
      </span>
      <div className="ml-auto flex items-center gap-2">
        {confirming ? (
          <>
            <Button
              disabled={busy}
              onClick={() => void confirm()}
              size="sm"
              type="button"
              variant="destructive"
            >
              {busy ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" className="size-3.5" />
              )}
              Confirm forget {count.toLocaleString("en-US")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              onClick={() => setConfirming(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              Forget selected
            </Button>
            <Button
              aria-label="Clear selection"
              onClick={onClear}
              size="sm"
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" className="size-3.5" />
              Clear
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
