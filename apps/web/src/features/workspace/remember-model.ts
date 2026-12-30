import { parseTags } from "../../lib/format";

export type RememberDraftSummary = Readonly<{
  approxTokens: number;
  chars: number;
  tagCount: number;
  tags: readonly string[];
}>;

/** Matches Cmd+Enter (macOS) or Ctrl+Enter (Linux/Windows) to submit capture. */
export function isRememberSubmitShortcut(
  event: Readonly<{ ctrlKey: boolean; key: string; metaKey: boolean }>,
): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey);
}

/** Summarizes draft size and deduplicated parsed tags for live feedback in RememberDialog. */
export function summarizeRememberDraft(
  content: string,
  tagsInput: string,
): RememberDraftSummary {
  const trimmed = content.trim();
  const chars = trimmed.length;
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of parseTags(tagsInput)) {
    const key = tag.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(tag);
  }
  return {
    approxTokens: chars > 0 ? Math.max(1, Math.ceil(chars / 4)) : 0,
    chars,
    tagCount: tags.length,
    tags,
  };
}

/** Removes a tag from the comma-separated tag field while preserving order. */
export function removeRememberTag(
  tagsInput: string,
  tagToRemove: string,
): string {
  const target = tagToRemove.trim().toLowerCase();
  return parseTags(tagsInput)
    .filter((tag) => tag.toLowerCase() !== target)
    .join(", ");
}
