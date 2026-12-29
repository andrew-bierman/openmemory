/**
 * Selection of memory rows for bulk actions.
 *
 * Everything here is pure: the table owns the React state, these helpers own
 * the rules (shift-click ranges, what "select all" means, dropping ids that
 * are no longer loaded) so they can be unit tested.
 */

type Row = { id: string; status: string };

/** Forgotten memories are already gone, so bulk forget skips them. */
export function isForgettable(memory: Row) {
  return memory.status !== "forgotten";
}

export function toggleId(selected: ReadonlySet<string>, id: string) {
  const next = new Set(selected);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

/**
 * Shift-click: select (or deselect) every row between the anchor and the
 * clicked row, the way file lists do. The range takes the state the clicked
 * row is moving to, so shift-clicking a selected row clears the range.
 */
export function toggleRange(
  selected: ReadonlySet<string>,
  memories: readonly Row[],
  anchorId: string | null,
  targetId: string,
) {
  const targetIndex = memories.findIndex((memory) => memory.id === targetId);
  const anchorIndex =
    anchorId === null
      ? -1
      : memories.findIndex((memory) => memory.id === anchorId);
  if (targetIndex === -1) {
    return new Set(selected);
  }
  if (anchorIndex === -1) {
    return toggleId(selected, targetId);
  }
  const select = !selected.has(targetId);
  const next = new Set(selected);
  const from = Math.min(anchorIndex, targetIndex);
  const to = Math.max(anchorIndex, targetIndex);
  for (const memory of memories.slice(from, to + 1)) {
    if (!isForgettable(memory)) {
      continue;
    }
    if (select) {
      next.add(memory.id);
    } else {
      next.delete(memory.id);
    }
  }
  return next;
}

/** The header checkbox: everything loaded, or nothing when all is selected. */
export function toggleAll(
  selected: ReadonlySet<string>,
  memories: readonly Row[],
) {
  const ids = memories.filter(isForgettable).map((memory) => memory.id);
  const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
  return allSelected ? new Set<string>() : new Set(ids);
}

export type SelectionState = "all" | "none" | "some";

export function selectionState(
  selected: ReadonlySet<string>,
  memories: readonly Row[],
): SelectionState {
  const ids = memories.filter(isForgettable);
  const count = ids.filter((memory) => selected.has(memory.id)).length;
  if (count === 0) {
    return "none";
  }
  return count === ids.length ? "all" : "some";
}

/**
 * Keeps only ids that are still forgettable rows of the list. A new filter
 * or a finished forget must never leave a hidden selection behind that the
 * next bulk action would silently act on. Returns the same set when nothing
 * changed so React can skip the render.
 */
export function pruneSelection(
  selected: ReadonlySet<string>,
  memories: readonly Row[],
) {
  if (selected.size === 0) {
    return selected;
  }
  const live = new Set(memories.filter(isForgettable).map((m) => m.id));
  const next = new Set([...selected].filter((id) => live.has(id)));
  return next.size === selected.size ? selected : next;
}

export type BatchResult = { failed: string[]; succeeded: string[] };

/**
 * Runs `worker` over `ids` with at most `concurrency` calls in flight and
 * never throws: failures are collected so one bad id does not stop the rest.
 * Results keep the order of `ids`.
 */
export async function runBounded(
  ids: readonly string[],
  worker: (id: string) => Promise<void>,
  concurrency: number,
): Promise<BatchResult> {
  const ok = new Array<boolean>(ids.length).fill(false);
  let cursor = 0;
  const lane = async () => {
    while (cursor < ids.length) {
      const index = cursor++;
      try {
        await worker(ids[index] as string);
        ok[index] = true;
      } catch {
        ok[index] = false;
      }
    }
  };
  const lanes = Math.max(1, Math.min(concurrency, ids.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  return {
    failed: ids.filter((_, index) => !ok[index]),
    succeeded: ids.filter((_, index) => ok[index]),
  };
}

export function bulkForgetMessage(result: BatchResult) {
  const done = result.succeeded.length;
  const noun = (count: number) => (count === 1 ? "memory" : "memories");
  if (result.failed.length === 0) {
    return `Forgot ${done} ${noun(done)}`;
  }
  if (done === 0) {
    return `Couldn’t forget ${result.failed.length} ${noun(result.failed.length)}`;
  }
  return `Forgot ${done} ${noun(done)}; ${result.failed.length} failed`;
}
