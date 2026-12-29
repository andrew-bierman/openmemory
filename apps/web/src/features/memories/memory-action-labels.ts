/**
 * Row actions in the memory table are icon-only buttons. Their accessible
 * names must say which memory they act on, or a screen reader user hears
 * "Inspect, Forget, Inspect, Forget" with no idea what is being inspected or
 * forgotten.
 */

/** Longest excerpt of the memory content that rides along in the label. */
export const MEMORY_LABEL_SNIPPET_LIMIT = 48;

export type MemoryRowAction = "Forget" | "Inspect";

/** The memory content on one line, cut to a readable length. */
export function memoryLabelSnippet(
  content: string,
  limit = MEMORY_LABEL_SNIPPET_LIMIT,
): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (collapsed.length <= limit) {
    return collapsed;
  }
  return `${collapsed.slice(0, limit).trimEnd()}…`;
}

/**
 * The accessible name of a row action: the visible word, then the memory it
 * belongs to. A memory with no content still names the action.
 */
export function memoryActionLabel(
  action: MemoryRowAction,
  content: string,
): string {
  const snippet = memoryLabelSnippet(content);
  return snippet ? `${action} memory: ${snippet}` : `${action} memory`;
}
