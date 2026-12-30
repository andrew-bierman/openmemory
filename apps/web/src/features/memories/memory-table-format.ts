import type { Memory } from "@openmemory/client";
import { DEFAULT_MEMORY_STATUS } from "./memories-search";

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

const MAX_TOOLTIP_TAGS = 4;
const MAX_MARKDOWN_TAGS = 4;

/** Formats an ISO timestamp as a short locale date using a hoisted formatter. */
export function formatShortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }
  return SHORT_DATE_FORMATTER.format(date);
}

/** Human-readable breakdown for the table's Signals count column. */
export function formatSignalsTooltip(
  memory: Pick<Memory, "entityIds" | "tags">,
): string {
  const tagCount = memory.tags.length;
  const entityCount = memory.entityIds.length;
  if (tagCount === 0 && entityCount === 0) {
    return "No tags or entities linked";
  }
  const parts: string[] = [];
  if (tagCount > 0) {
    const preview = memory.tags.slice(0, MAX_TOOLTIP_TAGS).join(", ");
    const extra =
      tagCount > MAX_TOOLTIP_TAGS ? ` +${tagCount - MAX_TOOLTIP_TAGS}` : "";
    parts.push(
      `${tagCount} ${tagCount === 1 ? "tag" : "tags"} (${preview}${extra})`,
    );
  }
  if (entityCount > 0) {
    parts.push(`${entityCount} ${entityCount === 1 ? "entity" : "entities"}`);
  }
  return parts.join(" · ");
}

/** Formats selected table rows as concise Markdown bullets for clipboard export. */
export function formatSelectedMemoriesMarkdown(
  memories: readonly Memory[],
  selected: ReadonlySet<string>,
): string {
  const lines: string[] = [];
  for (const memory of memories) {
    if (!selected.has(memory.id)) {
      continue;
    }
    const content = memory.content.replace(/\s+/g, " ").trim();
    const tagPreview = memory.tags
      .slice(0, MAX_MARKDOWN_TAGS)
      .map((tag) => `#${tag}`)
      .join(", ");
    const extraTags =
      memory.tags.length > MAX_MARKDOWN_TAGS
        ? ` +${memory.tags.length - MAX_MARKDOWN_TAGS}`
        : "";
    const tagSuffix = tagPreview ? ` (${tagPreview}${extraTags})` : "";
    lines.push(`- **[${memory.type}]** ${content}${tagSuffix}`);
  }
  return lines.join("\n");
}

/** Counts non-default filters currently narrowing the memory table. */
export function countActiveTableFilters({
  filter,
  statusFilter,
  typeFilter,
}: Readonly<{
  filter: string;
  statusFilter: string;
  typeFilter: string;
}>): number {
  let count = 0;
  if (filter.trim()) {
    count += 1;
  }
  if (typeFilter && typeFilter !== "all") {
    count += 1;
  }
  if (statusFilter && statusFilter !== DEFAULT_MEMORY_STATUS) {
    count += 1;
  }
  return count;
}
