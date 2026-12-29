import type { Memory } from "@openmemory/client";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  pruneSelection,
  toggleAll,
  toggleId,
  toggleRange,
} from "./memory-selection";

/** The selected rows of the memory table and the ways to change them. */
export function useMemorySelection(memories: Memory[]) {
  const [rawSelected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const anchorRef = useRef<string | null>(null);
  // A new filter or a refreshed page must not leave a hidden selection that
  // the next bulk action would silently act on: only ids that are still
  // loaded count, and every change starts from that pruned set.
  const selected = useMemo(
    () => pruneSelection(rawSelected, memories),
    [memories, rawSelected],
  );
  const onToggleSelect = useCallback(
    (id: string, shiftKey = false) => {
      // Read the anchor now: state updaters run later, after it has moved.
      const anchor = anchorRef.current;
      setSelected((current) =>
        shiftKey
          ? toggleRange(pruneSelection(current, memories), memories, anchor, id)
          : toggleId(pruneSelection(current, memories), id),
      );
      anchorRef.current = id;
    },
    [memories],
  );
  const onToggleAll = useCallback(
    () =>
      setSelected((current) =>
        toggleAll(pruneSelection(current, memories), memories),
      ),
    [memories],
  );
  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelected(new Set());
  }, []);
  return { clearSelection, onToggleAll, onToggleSelect, selected };
}
