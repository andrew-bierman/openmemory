import type { Memory, UpdateMemoryInput } from "@openmemory/client";
import { CreateMemoryFieldsSchema } from "@openmemory/core";
import { parseTags } from "../../lib/format";

/** The edit form's fields as typed. */
export type MemoryEditDraft = {
  content: string;
  importance: string;
  tags: string;
};

const contentSchema = CreateMemoryFieldsSchema.shape.content;
const tagsSchema = CreateMemoryFieldsSchema.shape.tags.removeDefault();

export function draftFromMemory(memory: Memory): MemoryEditDraft {
  return {
    content: memory.content,
    importance:
      memory.importance === undefined ? "" : String(memory.importance),
    tags: memory.tags.join(", "),
  };
}

/** Only the current version can be edited; the others are history. */
export function isMemoryEditable(memory: Memory) {
  return memory.status === "active";
}

export function normalizeTags(value: string) {
  return [...new Set(parseTags(value))];
}

export function validateEditContent(value: string) {
  if (!value.trim()) {
    return "Write something to remember.";
  }
  const result = contentSchema.safeParse(value);
  return result.success ? undefined : result.error.issues[0]?.message;
}

export function validateEditTags(value: string) {
  return tagsSchema.safeParse(normalizeTags(value)).success
    ? undefined
    : "Use up to 50 comma-separated tags, 80 characters each.";
}

/** An empty field keeps the importance the memory has. */
export function validateEditImportance(value: string) {
  if (!value.trim()) {
    return undefined;
  }
  const importance = Number(value);
  return importance >= 0 && importance <= 1
    ? undefined
    : "Use a number from 0 to 1.";
}

/** The new tags, or `undefined` when they are still the memory's own. */
function editedTags(memory: Memory, draft: MemoryEditDraft) {
  // Untouched text is no edit, even when a tag holds a comma and would split.
  if (draft.tags === draftFromMemory(memory).tags) {
    return undefined;
  }
  const next = normalizeTags(draft.tags);
  const current = new Set(memory.tags);
  return next.length === current.size && next.every((tag) => current.has(tag))
    ? undefined
    : next;
}

function editedImportance(memory: Memory, draft: MemoryEditDraft) {
  if (!draft.importance.trim()) {
    return undefined;
  }
  const next = Number(draft.importance);
  return next === memory.importance ? undefined : next;
}

export function isEditDirty(memory: Memory, draft: MemoryEditDraft) {
  return (
    draft.content !== memory.content ||
    editedTags(memory, draft) !== undefined ||
    editedImportance(memory, draft) !== undefined
  );
}

function futureTimestamp(value: string | undefined, now: Date) {
  const time = value === undefined ? Number.NaN : Date.parse(value);
  return time > now.getTime() ? new Date(time).toISOString() : undefined;
}

/**
 * The body that replaces `memory` with the draft. Unchanged tags and importance
 * are left out, so the API carries them over. It does not carry over a start or
 * an expiry, so those still ahead are sent again: fixing a typo must not make a
 * temporary memory permanent.
 */
export function buildUpdateInput(
  memory: Memory,
  draft: MemoryEditDraft,
  now: Date,
): UpdateMemoryInput {
  const tags = editedTags(memory, draft);
  const importance = editedImportance(memory, draft);
  const validFrom = futureTimestamp(memory.validFrom, now);
  const validUntil = futureTimestamp(memory.validUntil, now);
  return {
    content: draft.content,
    relationship: "updates",
    ...(tags === undefined ? {} : { tags }),
    ...(importance === undefined ? {} : { importance }),
    ...(validFrom === undefined ? {} : { validFrom }),
    ...(validUntil === undefined ? {} : { validUntil }),
  };
}
