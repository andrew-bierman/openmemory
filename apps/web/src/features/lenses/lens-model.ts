import type { Lens, LensInput, Memory } from "@openmemory/client";
import { LensIdSchema } from "@openmemory/core";

export function lensLabel(lens: Pick<Lens, "id" | "name">): string {
  return lens.name?.trim() || lens.id;
}

/** Everything a person sets on a lens, with nothing left out. */
export type LensDraft = Required<LensInput>;

export const BLANK_LENS: LensDraft = {
  consolidated: false,
  description: "",
  excludeTags: [],
  includeTags: [],
  match: "any",
  name: "",
  types: [],
};

export function lensToDraft(lens: Lens): LensDraft {
  return {
    consolidated: lens.consolidated ?? false,
    description: lens.description ?? "",
    excludeTags: lens.excludeTags ?? [],
    includeTags: lens.includeTags ?? [],
    match: lens.match ?? "any",
    name: lens.name ?? "",
    types: lens.types ?? [],
  };
}

/** The API refuses an empty name or description; leaving it out clears it. */
export function draftToInput(draft: LensDraft): LensInput {
  return {
    ...draft,
    description: draft.description.trim() || undefined,
    name: draft.name.trim() || undefined,
  };
}

/** No rule narrows the lens, so it shows every active memory. */
export function holdsEverything(
  draft: Pick<LensDraft, "excludeTags" | "includeTags" | "match" | "types">,
): boolean {
  return (
    draft.match === "any" &&
    draft.includeTags.length === 0 &&
    draft.excludeTags.length === 0 &&
    draft.types.length === 0
  );
}

const MAX_ID_LENGTH = 64;

/**
 * The id a new lens gets from its name. A name without a Latin letter or a
 * digit, such as an emoji, gets one from its characters.
 */
export function lensIdFromName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "";
  }
  const slug = trimmed
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const readable = slug.replaceAll("-", "");
  const id = readable
    ? slug
    : `lens-${Array.from(trimmed, (character) =>
        (character.codePointAt(0) ?? 0).toString(36),
      ).join("-")}`;
  const clean = id
    .replace(/^-+/, "")
    .slice(0, MAX_ID_LENGTH)
    .replace(/-+$/, "");
  return LensIdSchema.parse(clean);
}

/** Tags are compared without case, as the API does. */
export function hasTag(tags: readonly string[], tag: string): boolean {
  const wanted = tag.toLowerCase();
  return tags.some((item) => item.toLowerCase() === wanted);
}

/** Filters candidate tag suggestions in O(S + T) without nested case scans. */
export function filterTagSuggestions(
  suggestions: readonly string[],
  selected: readonly string[],
  draft: string,
  limit: number,
): string[] {
  if (limit <= 0 || suggestions.length === 0) {
    return [];
  }
  const selectedLower = new Set(selected.map((tag) => tag.toLowerCase()));
  const typed = draft.trim().toLowerCase();
  const offered: string[] = [];
  for (const tag of suggestions) {
    const lower = tag.toLowerCase();
    if (selectedLower.has(lower)) {
      continue;
    }
    if (typed && !lower.includes(typed)) {
      continue;
    }
    offered.push(tag);
    if (offered.length >= limit) {
      break;
    }
  }
  return offered;
}

/** Appends unique incoming tags case-insensitively in O(C + I). */
export function mergeUniqueTags(
  current: readonly string[],
  incoming: readonly string[],
): string[] {
  const seen = new Set(current.map((tag) => tag.toLowerCase()));
  let next: string[] | null = null;
  for (const tag of incoming) {
    const lower = tag.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    next ??= [...current];
    next.push(tag);
  }
  return next ?? [...current];
}

/** Concise tooltip summary of a lens's active filter rules. */
export function summarizeLensRules(
  lens: Pick<
    Lens,
    "consolidated" | "excludeTags" | "includeTags" | "match" | "types"
  >,
): string {
  if (lens.match === "assigned") {
    return lens.consolidated ? "Hand-picked · consolidated" : "Hand-picked";
  }
  const parts: string[] = [];
  const includeCount = lens.includeTags?.length ?? 0;
  const excludeCount = lens.excludeTags?.length ?? 0;
  const typeCount = lens.types?.length ?? 0;
  if (includeCount > 0) {
    parts.push(
      includeCount === 1 ? "1 include tag" : `${includeCount} include tags`,
    );
  }
  if (excludeCount > 0) {
    parts.push(
      excludeCount === 1 ? "1 exclude tag" : `${excludeCount} exclude tags`,
    );
  }
  if (typeCount > 0) {
    parts.push(typeCount === 1 ? "1 type" : `${typeCount} types`);
  }
  if (lens.consolidated) {
    parts.push("consolidated");
  }
  return parts.length > 0 ? parts.join(" · ") : "All memories";
}

/**
 * Tags of `memories`, most used first. Tags that fit `hints` (the words of a
 * starter) come before the rest.
 */
export function rankTags(
  memories: readonly Pick<Memory, "tags">[],
  hints: readonly string[] = [],
): string[] {
  const counts = new Map<string, { count: number; tag: string }>();
  for (const memory of memories) {
    for (const tag of memory.tags) {
      const key = tag.toLowerCase();
      const entry = counts.get(key);
      if (entry) {
        entry.count += 1;
      } else {
        counts.set(key, { count: 1, tag });
      }
    }
  }
  const hinted = new Set(hints);
  return [...counts.entries()]
    .sort(
      ([a, left], [b, right]) =>
        Number(hinted.has(b)) - Number(hinted.has(a)) ||
        right.count - left.count ||
        a.localeCompare(b),
    )
    .map(([, entry]) => entry.tag);
}
