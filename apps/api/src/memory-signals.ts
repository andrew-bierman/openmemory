export type EnrichMemoryInputOptions = {
  /**
   * Keep `tags` undefined when the caller omitted them so update paths can
   * merge extracted tags into existing tags instead of replacing them.
   */
  preserveOmittedTags?: boolean;
};

export function enrichMemoryInput<
  T extends {
    content?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
    entityIds?: string[];
  },
>(
  input: T,
  options: EnrichMemoryInputOptions = {},
): T & {
  tags?: string[];
  entityIds?: string[];
  metadata?: Record<string, unknown>;
} {
  if (!input.content?.trim()) {
    return input;
  }

  const extracted = extractMemorySignals(input.content);
  const tags =
    options.preserveOmittedTags && input.tags === undefined
      ? undefined
      : mergeCapped(input.tags ?? [], extracted.tags, MEMORY_TAG_LIMIT);
  return {
    ...input,
    tags,
    entityIds: mergeCapped(
      input.entityIds ?? [],
      extracted.entityIds,
      MEMORY_ENTITY_LIMIT,
    ),
    metadata: {
      ...(input.metadata ?? {}),
      extraction: {
        strategy: "deterministic-v1",
        entityIds: extracted.entityIds,
        relationships: extracted.relationships,
        tags: extracted.tags,
      },
    },
  };
}

const TITLE_ENTITY_REGEX = /\b[A-Z][a-z0-9]+(?:\s+[A-Z][a-z0-9]+){0,3}\b/g;
const ACRONYM_ENTITY_REGEX = /\b[A-Z]{2,}\b/g;
const HASHTAG_REGEX = /#([a-zA-Z0-9_-]{2,40})/g;
const TOKEN_SCAN_REGEX = /[a-z0-9]+/gi;
const RELATIONSHIP_VERB_HINT =
  /\b(?:depends on|needs|requires|supports|enables|backs|blocks|prevents|replaces|supersedes|extends|builds on|uses|calls|improves|optimizes)\b/;

export function extractMemorySignals(content: string) {
  const entityIds = new Set<string>();
  const tags = new Set<string>();
  const relationships = new Map<string, ExtractedRelationship>();

  for (const match of content.matchAll(TITLE_ENTITY_REGEX)) {
    if (match.index && content[match.index - 1] === "#") {
      continue;
    }

    const value = stripLeadingCommonTitleWords(match[0].trim());
    if (value.length >= 3 && !COMMON_TITLE_WORDS.has(value)) {
      entityIds.add(entityId(value));
    }
  }

  for (const match of content.matchAll(ACRONYM_ENTITY_REGEX)) {
    if (match.index && content[match.index - 1] === "#") {
      continue;
    }

    entityIds.add(entityId(match[0]));
  }

  if (content.includes("#")) {
    for (const match of content.matchAll(HASHTAG_REGEX)) {
      tags.add(match[1]!.toLowerCase());
    }
  }

  for (const match of content.matchAll(TOKEN_SCAN_REGEX)) {
    const term = match[0].toLowerCase();
    if (DOMAIN_TAGS.has(term)) {
      tags.add(term);
    }
  }

  if (RELATIONSHIP_VERB_HINT.test(content)) {
    for (const relationship of extractRelationships(content)) {
      entityIds.add(relationship.sourceEntityId);
      entityIds.add(relationship.targetEntityId);
      relationships.set(
        `${relationship.sourceEntityId}:${relationship.relationship}:${relationship.targetEntityId}`,
        relationship,
      );
    }
  }

  return {
    entityIds: [...entityIds].slice(0, 30),
    relationships: [...relationships.values()].slice(0, 20),
    tags: [...tags].slice(0, 20),
  };
}

/** Mirrors `CreateMemorySchema` `tags.max(50)` / `entityIds.max(50)`. */
export const MEMORY_TAG_LIMIT = 50;
export const MEMORY_ENTITY_LIMIT = 50;

/**
 * Union caller values with derived values without pushing the list past
 * `cap`. Derived values only fill remaining headroom, so enrichment never
 * turns a valid write into an invalid one; an already oversized caller list
 * is left for schema validation to reject.
 */
export function mergeCapped(
  provided: string[],
  derived: string[],
  cap: number,
): string[] {
  const base = mergeUnique(provided);
  if (base.length >= cap) return base;
  return mergeUnique([...base, ...derived]).slice(0, cap);
}

/**
 * Trims tag and entity lists to the schema limits. Extraction used to grow
 * them past 50, which made exports holding those rows impossible to restore.
 */
export function clampMemoryLists<
  T extends { tags?: unknown; entityIds?: unknown },
>(memory: T): T {
  const { tags, entityIds } = memory;
  return {
    ...memory,
    ...(Array.isArray(tags) ? { tags: tags.slice(0, MEMORY_TAG_LIMIT) } : {}),
    ...(Array.isArray(entityIds)
      ? { entityIds: entityIds.slice(0, MEMORY_ENTITY_LIMIT) }
      : {}),
  };
}

export function mergeUnique(values: string[]) {
  // Tags are matched case-insensitively by lenses and plugins, so keep one
  // spelling of each value instead of storing case-only duplicates.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

export function entityId(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
}

function stripLeadingCommonTitleWords(value: string) {
  const words = value.split(/\s+/);
  while (words.length > 1 && COMMON_TITLE_WORDS.has(words[0] ?? "")) {
    words.shift();
  }
  return words.join(" ");
}

function extractRelationships(content: string) {
  const relationships: ExtractedRelationship[] = [];
  for (const pattern of RELATIONSHIP_PATTERNS) {
    for (const match of content.matchAll(pattern.regex)) {
      const source = stripLeadingCommonTitleWords((match[1] ?? "").trim());
      const target = stripLeadingCommonTitleWords((match[2] ?? "").trim());
      const sourceEntityId = entityId(source);
      const targetEntityId = entityId(target);
      if (
        sourceEntityId &&
        targetEntityId &&
        sourceEntityId !== targetEntityId
      ) {
        relationships.push({
          source,
          sourceEntityId,
          target,
          targetEntityId,
          relationship: pattern.relationship,
        });
      }
    }
  }
  return relationships;
}

export type ExtractedRelationship = {
  source: string;
  sourceEntityId: string;
  target: string;
  targetEntityId: string;
  relationship:
    | "blocks"
    | "depends_on"
    | "extends"
    | "improves"
    | "replaces"
    | "supports"
    | "uses";
};

const ENTITY_PHRASE = String.raw`([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+){0,4}|[A-Z]{2,})`;

const RELATIONSHIP_PATTERNS: Array<{
  relationship: ExtractedRelationship["relationship"];
  regex: RegExp;
}> = [
  {
    relationship: "depends_on",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:depends on|needs|requires)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "supports",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:supports|enables|backs)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "blocks",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:blocks|prevents)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "replaces",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:replaces|supersedes)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "extends",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:extends|builds on)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "uses",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:uses|calls)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
  {
    relationship: "improves",
    regex: new RegExp(
      `${ENTITY_PHRASE}\\s+(?:improves|optimizes)\\s+${ENTITY_PHRASE}`,
      "g",
    ),
  },
];

const COMMON_TITLE_WORDS = new Set([
  "The",
  "This",
  "That",
  "When",
  "Where",
  "OpenMemory",
]);

const DOMAIN_TAGS = new Set([
  "api",
  "auth",
  "cloudflare",
  "durable",
  "graph",
  "mcp",
  "memory",
  "oauth",
  "rag",
  "vectorize",
]);
