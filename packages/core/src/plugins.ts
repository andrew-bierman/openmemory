import { z } from "zod";
import {
  DreamDistillProcedurePayloadSchema,
  DreamLinkMemoriesPayloadSchema,
  DreamMergeDuplicatePayloadSchema,
  DreamSupersedeOutdatedPayloadSchema,
} from "./dream-schemas";
import {
  GraphRelationshipSchema,
  MEMORY_TYPES,
  type MemoryType,
  MemoryTypeSchema,
} from "./memory-schemas";

/**
 * Versioned contract shared by the OpenMemory API, the typed client, and
 * third-party plugin authors. Bump only when the wire format changes in a
 * way an existing plugin endpoint could misread.
 */
export const PLUGIN_SDK_VERSION = "2026-06";

export const PLUGIN_HOOKS = ["on_remember", "on_recall", "on_dream"] as const;
export const PluginHookSchema = z.enum(PLUGIN_HOOKS);
export type PluginHook = z.infer<typeof PluginHookSchema>;

export const PLUGIN_RUNTIMES = ["webhook", "dynamic_worker"] as const;
export const PluginRuntimeSchema = z.enum(PLUGIN_RUNTIMES);
export type PluginRuntime = z.infer<typeof PluginRuntimeSchema>;

export const PLUGIN_OUTCOME_STATUSES = [
  "ok",
  "error",
  "timeout",
  "invalid_output",
  "blocked",
  "unconfigured",
] as const;
export const PluginOutcomeStatusSchema = z.enum(PLUGIN_OUTCOME_STATUSES);
export type PluginOutcomeStatus = z.infer<typeof PluginOutcomeStatusSchema>;

/** Hard ceilings enforced on every plugin invocation, regardless of plan. */
export const PLUGIN_LIMITS = {
  maxTimeoutMs: 3_000,
  minTimeoutMs: 100,
  defaultTimeoutMs: 2_000,
  maxResponseBytes: 64 * 1024,
  maxPayloadContentChars: 16_000,
  maxAddedTags: 20,
  maxEntities: 20,
  maxLinks: 10,
  maxMetadataKeys: 20,
  maxMetadataBytes: 4_096,
  maxMetadataStringChars: 500,
  maxScoreAdjustments: 50,
  maxScoreAdjustment: 0.25,
  maxAnnotations: 50,
  maxAnnotationChars: 280,
  maxDreamOperations: 25,
  maxRecallResults: 50,
  maxDreamMemories: 100,
  signatureToleranceSeconds: 300,
  maxErrorChars: 300,
  /**
   * Circuit breaker: a plugin is auto-disabled once its consecutive failure
   * count exceeds this value. Re-enable with `PATCH {"enabled": true}`.
   */
  maxConsecutiveFailures: 10,
  /** Max user-chosen `workerScript` length (dispatch name adds a prefix). */
  maxWorkerScriptChars: 40,
} as const;

/** Ports a production webhook endpoint may use (default 443 or 8443). */
export const PLUGIN_ALLOWED_PORTS = ["", "443", "8443"] as const;
const PLUGIN_ALLOWED_PORT_SET = new Set<string>(PLUGIN_ALLOWED_PORTS);
const MEMORY_TYPE_SET = new Set<string>(MEMORY_TYPES);

export const PLUGIN_HEADERS = {
  signature: "X-OpenMemory-Signature-256",
  timestamp: "X-OpenMemory-Timestamp",
  pluginId: "X-OpenMemory-Plugin-Id",
  hook: "X-OpenMemory-Hook",
  sdkVersion: "X-OpenMemory-Plugin-Sdk",
} as const;

export const createPluginId = () => `plg_${crypto.randomUUID()}`;

export const PLUGIN_WORKER_SCRIPT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Tag length is checked by zod `.max(80)` (UTF-16 units), like `CreateMemorySchema`. */
const PLUGIN_TAG_CHARSET_PATTERN = /^[^\p{Cc}]+$/u;
const PLUGIN_TAG_MAX_CHARS = 80;
const PLUGIN_METADATA_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,64}$/;
function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

const PluginNameSchema = z.string().trim().min(1).max(80);
const PluginDescriptionSchema = z.string().trim().max(500);
const PluginHooksSchema = z
  .array(PluginHookSchema)
  .min(1)
  .max(PLUGIN_HOOKS.length)
  .transform((hooks) => [...new Set(hooks)]);
const PluginSigningSecretSchema = z.string().min(32).max(256);
const PluginTimeoutSchema = z
  .number()
  .int()
  .min(PLUGIN_LIMITS.minTimeoutMs)
  .max(PLUGIN_LIMITS.maxTimeoutMs);
const PluginWorkerScriptSchema = z
  .string()
  .regex(
    PLUGIN_WORKER_SCRIPT_PATTERN,
    "workerScript must be 1-40 lowercase letters, digits, '-' or '_'",
  );
const PluginEndpointUrlSchema = z.string().min(1).max(2_048);

const PluginConfigShape = {
  name: PluginNameSchema,
  description: PluginDescriptionSchema.optional(),
  runtime: PluginRuntimeSchema,
  endpointUrl: PluginEndpointUrlSchema.optional(),
  workerScript: PluginWorkerScriptSchema.optional(),
  hooks: PluginHooksSchema,
  enabled: z.boolean(),
  timeoutMs: PluginTimeoutSchema,
};

function refineRuntimeTarget(
  value: {
    runtime: PluginRuntime;
    endpointUrl?: string;
    workerScript?: string;
  },
  ctx: z.RefinementCtx,
) {
  if (value.runtime === "webhook" && !value.endpointUrl) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["endpointUrl"],
      message: "endpointUrl is required for webhook plugins",
    });
  }
  if (value.runtime === "dynamic_worker" && !value.workerScript) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["workerScript"],
      message: "workerScript is required for dynamic_worker plugins",
    });
  }
}

/** Full persisted configuration (after defaults and patch merge). */
export const PluginConfigSchema = z
  .object(PluginConfigShape)
  .superRefine(refineRuntimeTarget);
export type PluginConfig = z.infer<typeof PluginConfigSchema>;

export const CreatePluginSchema = z
  .object({
    ...PluginConfigShape,
    enabled: z.boolean().default(true),
    timeoutMs: PluginTimeoutSchema.default(PLUGIN_LIMITS.defaultTimeoutMs),
    signingSecret: PluginSigningSecretSchema.optional(),
  })
  .strict()
  .superRefine(refineRuntimeTarget);
export type CreatePluginInput = z.input<typeof CreatePluginSchema>;
export type CreatePluginParsed = z.infer<typeof CreatePluginSchema>;

export const UpdatePluginSchema = z
  .object({
    name: PluginNameSchema.optional(),
    description: PluginDescriptionSchema.nullable().optional(),
    runtime: PluginRuntimeSchema.optional(),
    endpointUrl: PluginEndpointUrlSchema.nullable().optional(),
    workerScript: PluginWorkerScriptSchema.nullable().optional(),
    hooks: PluginHooksSchema.optional(),
    enabled: z.boolean().optional(),
    timeoutMs: PluginTimeoutSchema.optional(),
    signingSecret: PluginSigningSecretSchema.optional(),
    rotateSigningSecret: z.boolean().optional(),
  })
  .strict();
export type UpdatePluginInput = z.input<typeof UpdatePluginSchema>;

/** Public plugin view. Never carries the signing secret. */
export const PluginRecordSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string(),
  description: z.string().optional(),
  runtime: PluginRuntimeSchema,
  endpointUrl: z.string().optional(),
  workerScript: z.string().optional(),
  hooks: z.array(PluginHookSchema),
  enabled: z.boolean(),
  hasSigningSecret: z.boolean(),
  secretHint: z.string().optional(),
  timeoutMs: z.number().int(),
  lastInvokedAt: z.string().optional(),
  lastStatus: PluginOutcomeStatusSchema.optional(),
  lastError: z.string().optional(),
  failureCount: z.number().int().min(0),
  sdkVersion: z.literal(PLUGIN_SDK_VERSION),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PluginRecord = z.infer<typeof PluginRecordSchema>;

/**
 * Plugin registration as stored in a snapshot. Signing secrets are never
 * included, so a plugin deleted after the snapshot cannot be recreated.
 */
export const PluginSnapshotEntrySchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  description: z.string().nullable(),
  runtime: PluginRuntimeSchema,
  endpointUrl: z.string().nullable(),
  workerScript: z.string().nullable(),
  hooks: z.array(PluginHookSchema),
  enabled: z.boolean(),
  timeoutMs: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PluginSnapshotEntry = z.infer<typeof PluginSnapshotEntrySchema>;

export const PluginTestRequestSchema = z
  .object({
    hook: PluginHookSchema.optional(),
    sample: z.record(z.unknown()).optional(),
  })
  .strict();
export type PluginTestRequest = z.infer<typeof PluginTestRequestSchema>;

// ---------------------------------------------------------------------------
// Hook payloads (what OpenMemory sends)
// ---------------------------------------------------------------------------

export const PluginMemorySnapshotSchema = z.object({
  id: z.string().optional(),
  content: z.string().max(PLUGIN_LIMITS.maxPayloadContentChars),
  contentTruncated: z.boolean().default(false),
  source: z.string().optional(),
  type: z.lazy(() => MemoryTypeSchema).optional(),
  tags: z.array(z.string()).default([]),
  entityIds: z.array(z.string()).default([]),
  metadata: z.record(z.unknown()).default({}),
  createdAt: z.string().optional(),
});
export type PluginMemorySnapshot = z.infer<typeof PluginMemorySnapshotSchema>;

export const PluginRememberPayloadSchema = z.object({
  memory: PluginMemorySnapshotSchema,
});
export const PluginRecallPayloadSchema = z.object({
  query: z.string().max(4_000),
  results: z
    .array(PluginMemorySnapshotSchema.extend({ score: z.number().optional() }))
    .max(PLUGIN_LIMITS.maxRecallResults),
});
export const PluginDreamPayloadSchema = z.object({
  memories: z
    .array(PluginMemorySnapshotSchema)
    .max(PLUGIN_LIMITS.maxDreamMemories),
});

export type PluginRememberPayload = z.input<typeof PluginRememberPayloadSchema>;
export type PluginRecallPayload = z.input<typeof PluginRecallPayloadSchema>;
export type PluginDreamPayload = z.input<typeof PluginDreamPayloadSchema>;

export type PluginHookPayloads = {
  on_remember: PluginRememberPayload;
  on_recall: PluginRecallPayload;
  on_dream: PluginDreamPayload;
};

/** JSON envelope POSTed to every plugin. The raw body is what gets signed. */
export type PluginInvocationEnvelope<H extends PluginHook = PluginHook> = {
  sdkVersion: typeof PLUGIN_SDK_VERSION;
  invocationId: string;
  pluginId: string;
  hook: H;
  dryRun: boolean;
  sentAt: string;
  data: PluginHookPayloads[H];
};

/** Truncate memory content before it leaves OpenMemory. */
export function toPluginMemorySnapshot(memory: {
  id?: string;
  content: string;
  source?: string;
  type?: string;
  tags?: string[];
  entityIds?: string[];
  metadata?: Record<string, unknown>;
  createdAt?: string;
}): PluginMemorySnapshot {
  const truncated =
    memory.content.length > PLUGIN_LIMITS.maxPayloadContentChars;
  const type =
    typeof memory.type === "string" && MEMORY_TYPE_SET.has(memory.type)
      ? (memory.type as MemoryType)
      : undefined;
  return {
    ...(memory.id ? { id: memory.id } : {}),
    content: truncated
      ? memory.content.slice(0, PLUGIN_LIMITS.maxPayloadContentChars)
      : memory.content,
    contentTruncated: truncated,
    ...(memory.source ? { source: memory.source } : {}),
    ...(type ? { type } : {}),
    tags: memory.tags ?? [],
    entityIds: memory.entityIds ?? [],
    metadata: memory.metadata ?? {},
    ...(memory.createdAt ? { createdAt: memory.createdAt } : {}),
  };
}

// ---------------------------------------------------------------------------
// Hook outputs (what plugins return) — validated and bounded
// ---------------------------------------------------------------------------

export type PluginLinkProposal = {
  targetId: string;
  relationship: z.infer<typeof GraphRelationshipSchema>;
  weight: number;
};

export type PluginRememberOutput = {
  tags: string[];
  entityIds: string[];
  category?: string;
  metadata: Record<string, string | number | boolean | null>;
  links: PluginLinkProposal[];
};

export type PluginRecallOutput = {
  scoreAdjustments: Array<{ memoryId: string; delta: number }>;
  annotations: Array<{ memoryId: string; note: string }>;
};

export const PluginDreamOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("link_memories"),
    summary: z.string().min(1).max(500),
    confidence: z.number().min(0).max(1).default(0.7),
    payload: z.lazy(() => DreamLinkMemoriesPayloadSchema),
  }),
  z.object({
    kind: z.literal("merge_duplicate"),
    summary: z.string().min(1).max(500),
    confidence: z.number().min(0).max(1).default(0.7),
    payload: z.lazy(() => DreamMergeDuplicatePayloadSchema),
  }),
  z.object({
    kind: z.literal("supersede_outdated"),
    summary: z.string().min(1).max(500),
    confidence: z.number().min(0).max(1).default(0.7),
    payload: z.lazy(() => DreamSupersedeOutdatedPayloadSchema),
  }),
  z.object({
    kind: z.literal("distill_procedure"),
    summary: z.string().min(1).max(500),
    confidence: z.number().min(0).max(1).default(0.7),
    payload: z.lazy(() => DreamDistillProcedurePayloadSchema),
  }),
]);
export type PluginDreamOperation = z.infer<typeof PluginDreamOperationSchema>;

export type PluginDreamOutput = {
  operations: PluginDreamOperation[];
};

export type PluginHookOutputs = {
  on_remember: PluginRememberOutput;
  on_recall: PluginRecallOutput;
  on_dream: PluginDreamOutput;
};

/** Outer structure check; items are filtered individually afterwards. */
const LooseArray = z.array(z.unknown()).max(1_000);
const RawRememberOutputSchema = z.object({
  tags: LooseArray.optional(),
  entityIds: LooseArray.optional(),
  category: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
  links: LooseArray.optional(),
});
const RawRecallOutputSchema = z.object({
  scoreAdjustments: LooseArray.optional(),
  annotations: LooseArray.optional(),
});
const RawDreamOutputSchema = z.object({
  operations: LooseArray.optional(),
});

const TagItemSchema = z
  .string()
  .trim()
  .min(1)
  .max(PLUGIN_TAG_MAX_CHARS)
  .regex(PLUGIN_TAG_CHARSET_PATTERN);
const EntityItemSchema = z.string().trim().min(1).max(160);
const MemoryIdItemSchema = z.string().trim().min(1).max(200);
const LinkItemSchema = z.object({
  targetId: MemoryIdItemSchema,
  relationship: z.lazy(() => GraphRelationshipSchema).default("relates_to"),
  weight: z.number().min(0.1).max(1).default(0.6),
});
const ScoreAdjustmentItemSchema = z.object({
  memoryId: MemoryIdItemSchema,
  delta: z.number().finite(),
});
const AnnotationItemSchema = z.object({
  memoryId: MemoryIdItemSchema,
  note: z.string().trim().min(1),
});

export type PluginOutputResult<H extends PluginHook> =
  | { ok: true; output: PluginHookOutputs[H]; truncated: boolean }
  | { ok: false; error: string };

function filterItems<T>(
  items: unknown[] | undefined,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  max: number,
  key: (item: T) => string,
): { items: T[]; truncated: boolean } {
  if (!items) return { items: [], truncated: false };
  const seen = new Set<string>();
  const out: T[] = [];
  let truncated = false;
  for (const raw of items) {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      truncated = true;
      continue;
    }
    const id = key(parsed.data);
    if (seen.has(id)) continue;
    if (out.length >= max) {
      truncated = true;
      break;
    }
    seen.add(id);
    out.push(parsed.data);
  }
  return { items: out, truncated };
}

function utf8ByteLength(value: string): number {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return TEXT_ENCODER.encode(value).byteLength;
    }
  }
  return value.length;
}

/**
 * Keeps only flat, primitive metadata with safe keys, capped by key count
 * and serialized size. Nested objects and functions are dropped.
 */
export function sanitizePluginMetadata(
  raw: Record<string, unknown> | undefined,
): {
  metadata: Record<string, string | number | boolean | null>;
  truncated: boolean;
} {
  const metadata: Record<string, string | number | boolean | null> = {};
  if (!raw) return { metadata, truncated: false };
  let truncated = false;
  let bytes = 2;
  let keyCount = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (
      !PLUGIN_METADATA_KEY_PATTERN.test(key) ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype"
    ) {
      truncated = true;
      continue;
    }
    let safe: string | number | boolean | null;
    if (typeof value === "string") {
      safe = value.slice(0, PLUGIN_LIMITS.maxMetadataStringChars);
      if (safe.length !== value.length) truncated = true;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      safe = value;
    } else if (typeof value === "boolean" || value === null) {
      safe = value;
    } else {
      truncated = true;
      continue;
    }
    const entryBytes =
      key.length + 2 + utf8ByteLength(JSON.stringify(safe)) + 2;
    if (
      keyCount >= PLUGIN_LIMITS.maxMetadataKeys ||
      bytes + entryBytes > PLUGIN_LIMITS.maxMetadataBytes
    ) {
      truncated = true;
      continue;
    }
    bytes += entryBytes;
    keyCount += 1;
    metadata[key] = safe;
  }
  return { metadata, truncated };
}

function formatZodError(error: z.ZodError): string {
  const issue = error.issues[0];
  const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  return `invalid_output: ${path}${issue?.message ?? "schema mismatch"}`.slice(
    0,
    PLUGIN_LIMITS.maxErrorChars,
  );
}

/**
 * Validate an untrusted plugin response and clamp it to the SDK limits.
 * Structural mismatches are rejected; individual bad items are dropped and
 * oversized collections are truncated (reported via `truncated`).
 */
export function normalizePluginOutput<H extends PluginHook>(
  hook: H,
  raw: unknown,
): PluginOutputResult<H> {
  const value = raw ?? {};
  if (typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "invalid_output: expected a JSON object" };
  }

  if (hook === "on_remember") {
    const parsed = RawRememberOutputSchema.safeParse(value);
    if (!parsed.success)
      return { ok: false, error: formatZodError(parsed.error) };
    const tags = filterItems(
      parsed.data.tags,
      TagItemSchema,
      PLUGIN_LIMITS.maxAddedTags,
      (tag) => tag.toLowerCase(),
    );
    const entityIds = filterItems(
      parsed.data.entityIds,
      EntityItemSchema,
      PLUGIN_LIMITS.maxEntities,
      (id) => id,
    );
    const links = filterItems(
      parsed.data.links,
      LinkItemSchema,
      PLUGIN_LIMITS.maxLinks,
      (link) => `${link.targetId}\u0000${link.relationship}`,
    );
    const metadata = sanitizePluginMetadata(parsed.data.metadata);
    const category = parsed.data.category?.trim().slice(0, 80);
    const output: PluginRememberOutput = {
      tags: tags.items,
      entityIds: entityIds.items,
      ...(category ? { category } : {}),
      metadata: metadata.metadata,
      links: links.items,
    };
    return {
      ok: true,
      output: output as PluginHookOutputs[H],
      truncated:
        tags.truncated ||
        entityIds.truncated ||
        links.truncated ||
        metadata.truncated ||
        (parsed.data.category?.trim().length ?? 0) > 80,
    };
  }

  if (hook === "on_recall") {
    const parsed = RawRecallOutputSchema.safeParse(value);
    if (!parsed.success)
      return { ok: false, error: formatZodError(parsed.error) };
    const adjustments = filterItems(
      parsed.data.scoreAdjustments,
      ScoreAdjustmentItemSchema,
      PLUGIN_LIMITS.maxScoreAdjustments,
      (item) => item.memoryId,
    );
    let clamped = false;
    const scoreAdjustments = adjustments.items.map((item) => {
      const delta = Math.max(
        -PLUGIN_LIMITS.maxScoreAdjustment,
        Math.min(PLUGIN_LIMITS.maxScoreAdjustment, item.delta),
      );
      if (delta !== item.delta) clamped = true;
      return { memoryId: item.memoryId, delta };
    });
    const annotations = filterItems(
      parsed.data.annotations,
      AnnotationItemSchema,
      PLUGIN_LIMITS.maxAnnotations,
      (item) => `${item.memoryId}\u0000${item.note}`,
    );
    let noteTruncated = false;
    const output: PluginRecallOutput = {
      scoreAdjustments,
      annotations: annotations.items.map((item) => {
        if (item.note.length > PLUGIN_LIMITS.maxAnnotationChars) {
          noteTruncated = true;
        }
        return {
          memoryId: item.memoryId,
          note: item.note.slice(0, PLUGIN_LIMITS.maxAnnotationChars),
        };
      }),
    };
    return {
      ok: true,
      output: output as PluginHookOutputs[H],
      truncated:
        adjustments.truncated ||
        annotations.truncated ||
        clamped ||
        noteTruncated,
    };
  }

  const parsed = RawDreamOutputSchema.safeParse(value);
  if (!parsed.success)
    return { ok: false, error: formatZodError(parsed.error) };
  let index = 0;
  const operations = filterItems(
    parsed.data.operations,
    PluginDreamOperationSchema,
    PLUGIN_LIMITS.maxDreamOperations,
    () => String(index++),
  );
  const output: PluginDreamOutput = { operations: operations.items };
  return {
    ok: true,
    output: output as PluginHookOutputs[H],
    truncated: operations.truncated,
  };
}

// ---------------------------------------------------------------------------
// Request signing (HMAC-SHA256 over `${timestamp}.${body}`)
// ---------------------------------------------------------------------------

const TEXT_ENCODER = new TextEncoder();
const HEX_BYTE_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);
const HMAC_KEY_CACHE_LIMIT = 64;
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();
const TIMESTAMP_RE = /^\d{1,12}$/;
const SIGNATURE_HEADER_RE = /^sha256=[0-9a-f]{64}$/i;
const IPV4_OCTET_RE = /^\d{1,3}$/;
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/;
const TRAILING_DOT_RE = /\.$/;
const NUMERIC_HOST_RE = /^[0-9.]+$/;
const HEX_PREFIX_RE = /^0x/i;
const WORKER_PREFIX_CACHE_LIMIT = 256;
const workerPrefixCache = new Map<string, Promise<string>>();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (const byte of bytes) {
    hex += HEX_BYTE_TABLE[byte];
  }
  return hex;
}

function getHmacSigningKey(secret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(secret);
  if (cached) {
    // Refresh LRU recency.
    hmacKeyCache.delete(secret);
    hmacKeyCache.set(secret, cached);
    return cached;
  }
  const keyPromise = crypto.subtle
    .importKey(
      "raw",
      TEXT_ENCODER.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    .catch((error) => {
      if (hmacKeyCache.get(secret) === keyPromise) {
        hmacKeyCache.delete(secret);
      }
      throw error;
    });
  if (hmacKeyCache.size >= HMAC_KEY_CACHE_LIMIT) {
    const oldestKey = hmacKeyCache.keys().next().value;
    if (oldestKey !== undefined) {
      hmacKeyCache.delete(oldestKey);
    }
  }
  hmacKeyCache.set(secret, keyPromise);
  return keyPromise;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await getHmacSigningKey(secret);
  return toHex(
    await crypto.subtle.sign("HMAC", key, TEXT_ENCODER.encode(message)),
  );
}

/** Compare two strings without short-circuiting on the first mismatch. */
export function timingSafeEqualString(a: string, b: string): boolean {
  const left = TEXT_ENCODER.encode(a);
  const right = TEXT_ENCODER.encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/** Returns the `X-OpenMemory-Signature-256` header value (`sha256=<hex>`). */
export async function signPluginPayload(
  payload: string,
  timestamp: string,
  secret: string,
): Promise<string> {
  return `sha256=${await hmacSha256Hex(secret, `${timestamp}.${payload}`)}`;
}

export type VerifyPluginSignatureOptions = {
  /** Maximum clock skew accepted, in seconds. Defaults to 300. */
  toleranceSeconds?: number;
  /** Override "now" (ms since epoch) for tests. */
  now?: number;
};

/**
 * Verify an inbound OpenMemory plugin request.
 *
 * ```ts
 * const body = await request.text();
 * const ok = await verifyPluginSignature(
 *   body,
 *   request.headers.get("X-OpenMemory-Timestamp") ?? "",
 *   env.OPENMEMORY_PLUGIN_SECRET,
 *   request.headers.get("X-OpenMemory-Signature-256") ?? "",
 * );
 * ```
 */
export async function verifyPluginSignature(
  payload: string,
  timestamp: string,
  secret: string,
  signatureHeader: string,
  options: VerifyPluginSignatureOptions = {},
): Promise<boolean> {
  const trimmedSignature = signatureHeader.trim();
  if (
    !secret ||
    !TIMESTAMP_RE.test(timestamp) ||
    !SIGNATURE_HEADER_RE.test(trimmedSignature)
  ) {
    return false;
  }
  const tolerance =
    options.toleranceSeconds ?? PLUGIN_LIMITS.signatureToleranceSeconds;
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  if (
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    !Number.isFinite(nowSeconds) ||
    Math.abs(nowSeconds - Number(timestamp)) > tolerance
  ) {
    return false;
  }
  const expected = await signPluginPayload(payload, timestamp, secret);
  return timingSafeEqualString(expected, trimmedSignature.toLowerCase());
}

/** 32 random bytes, hex-encoded with an `omps_` prefix. */
export function generatePluginSigningSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `omps_${toHex(bytes.buffer)}`;
}

// ---------------------------------------------------------------------------
// SSRF guard for webhook endpoints
// ---------------------------------------------------------------------------

export type PluginUrlValidation =
  { ok: true; url: URL } | { ok: false; reason: string };

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
];
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) =>
    IPV4_OCTET_RE.test(part) ? Number(part) : Number.NaN,
  );
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [number, number]> = (
  [
    [[0, 0, 0, 0], 8], // "this" network
    [[10, 0, 0, 0], 8], // RFC 1918
    [[100, 64, 0, 0], 10], // RFC 6598 carrier-grade NAT
    [[127, 0, 0, 0], 8], // loopback
    [[169, 254, 0, 0], 16], // link-local / cloud metadata
    [[172, 16, 0, 0], 12], // RFC 1918
    [[192, 0, 0, 0], 24], // IETF protocol assignments
    [[192, 0, 2, 0], 24], // TEST-NET-1
    [[192, 88, 99, 0], 24], // 6to4 relay anycast
    [[192, 168, 0, 0], 16], // RFC 1918
    [[198, 18, 0, 0], 15], // benchmarking
    [[198, 51, 100, 0], 24], // TEST-NET-2
    [[203, 0, 113, 0], 24], // TEST-NET-3
    [[224, 0, 0, 0], 4], // multicast
    [[240, 0, 0, 0], 4], // reserved + broadcast
  ] as const
).map(([base, bits]) => {
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  const baseValue =
    (((base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3]) >>> 0) &
    mask;
  return [baseValue, mask] as const;
});

function isBlockedIpv4(octets: number[]): boolean {
  const value =
    ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>>
    0;
  for (const [maskedBase, mask] of BLOCKED_IPV4_CIDRS) {
    if ((value & mask) === maskedBase) {
      return true;
    }
  }
  return false;
}

/** Expand an IPv6 literal (no brackets) into 8 16-bit groups. */
function parseIpv6(host: string): number[] | null {
  let input = host.toLowerCase();
  const zoneIndex = input.indexOf("%");
  if (zoneIndex !== -1) input = input.slice(0, zoneIndex);
  let tail: number[] = [];
  const lastColon = input.lastIndexOf(":");
  const maybeV4 = input.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    const v4 = parseIpv4(maybeV4);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    input = `${input.slice(0, lastColon + 1)}0:0`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string) =>
    part === ""
      ? []
      : part.split(":").map((group) => {
          if (!IPV6_GROUP_RE.test(group)) return Number.NaN;
          return Number.parseInt(group, 16);
        });
  const head = parseGroups(halves[0]);
  const rest = halves.length === 2 ? parseGroups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...new Array(Math.max(0, missing)).fill(0), ...rest];
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  if (tail.length === 2) {
    groups[6] = tail[0];
    groups[7] = tail[1];
  }
  return groups;
}

function hasAllZeroPrefix(groups: number[], count: number): boolean {
  for (let i = 0; i < count; i += 1) {
    if (groups[i] !== 0) return false;
  }
  return true;
}

function isBlockedIpv6(groups: number[]): boolean {
  // :: and ::1
  if (hasAllZeroPrefix(groups, 7) && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (hasAllZeroPrefix(groups, 5) && (groups[5] === 0xffff || groups[5] === 0)) {
    const v4 = [
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ];
    return isBlockedIpv4(v4) || groups[5] === 0;
  }
  // SIIT IPv4-translated ::ffff:0:a.b.c.d (RFC 2765) embeds IPv4
  if (hasAllZeroPrefix(groups, 4) && groups[4] === 0xffff && groups[5] === 0) {
    return true;
  }
  // Local-use NAT64 64:ff9b:1::/48 (RFC 8215) can reach private networks
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups[2] === 1) {
    return true;
  }
  // NAT64 64:ff9b::/96 embeds IPv4
  if (groups[0] === 0x64 && groups[1] === 0xff9b) {
    const v4 = [
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ];
    if (isBlockedIpv4(v4)) return true;
  }
  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (RFC 4193)
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // documentation
  if (first === 0x2002) return true; // 6to4 can embed private IPv4
  if (first === 0x2001 && groups[1] === 0) return true; // Teredo
  if (
    first === 0x0100 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0
  ) {
    return true; // 100::/64 discard-only
  }
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  const v4 = parseIpv4(hostname);
  if (v4) return v4[0] === 127;
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const v6 = parseIpv6(hostname.slice(1, -1));
    return Boolean(v6 && hasAllZeroPrefix(v6, 7) && v6[7] === 1);
  }
  return false;
}

/**
 * SSRF guard for plugin webhook URLs. Requires `https:`, rejects embedded
 * credentials, control characters, loopback/private/link-local/metadata
 * addresses, and internal-only hostnames. `allowLocalhost` (local dev only)
 * additionally permits `http:`/`https:` to loopback hosts.
 */
export function validatePluginEndpointUrl(
  input: string,
  options: { allowLocalhost?: boolean } = {},
): PluginUrlValidation {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, reason: "url_required" };
  }
  if (input.length > 2_048) return { ok: false, reason: "url_too_long" };
  if (hasControlOrSpace(input) || input.includes("\\")) {
    return { ok: false, reason: "url_invalid_characters" };
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "url_invalid" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "url_credentials_forbidden" };
  }
  const hostname = url.hostname.toLowerCase().replace(TRAILING_DOT_RE, "");
  if (!hostname) return { ok: false, reason: "url_invalid" };

  if (options.allowLocalhost && isLoopbackHost(hostname)) {
    if (url.protocol === "https:" || url.protocol === "http:") {
      return { ok: true, url };
    }
    return { ok: false, reason: "url_https_required" };
  }

  if (url.protocol !== "https:") {
    return { ok: false, reason: "url_https_required" };
  }
  if (!options.allowLocalhost && !PLUGIN_ALLOWED_PORT_SET.has(url.port)) {
    return { ok: false, reason: "url_port_forbidden" };
  }
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    return { ok: false, reason: "url_private_host" };
  }
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const groups = parseIpv6(hostname.slice(1, -1));
    if (!groups || isBlockedIpv6(groups)) {
      return { ok: false, reason: "url_private_address" };
    }
    return { ok: true, url };
  }
  const v4 = parseIpv4(hostname);
  if (v4) {
    return isBlockedIpv4(v4)
      ? { ok: false, reason: "url_private_address" }
      : { ok: true, url };
  }
  // WHATWG URL already normalizes decimal/hex/octal IPv4 forms; anything that
  // still looks numeric-only is suspicious.
  if (NUMERIC_HOST_RE.test(hostname) || HEX_PREFIX_RE.test(hostname)) {
    return { ok: false, reason: "url_private_address" };
  }
  if (!hostname.includes(".")) {
    return { ok: false, reason: "url_private_host" };
  }
  return { ok: true, url };
}

/**
 * Tenant-scoped prefix for `dynamic_worker` dispatch names. Derived from the
 * authenticated tenant, so a tenant can only reach scripts deployed under
 * its own prefix in the dispatch namespace.
 */
export function pluginWorkerScriptPrefix(tenantId: string): Promise<string> {
  const cached = workerPrefixCache.get(tenantId);
  if (cached) {
    workerPrefixCache.delete(tenantId);
    workerPrefixCache.set(tenantId, cached);
    return cached;
  }
  const promise = crypto.subtle
    .digest("SHA-256", TEXT_ENCODER.encode(`openmemory-plugin:${tenantId}`))
    .then((digest) => `omp-${toHex(digest).slice(0, 16)}-`)
    .catch((error) => {
      if (workerPrefixCache.get(tenantId) === promise) {
        workerPrefixCache.delete(tenantId);
      }
      throw error;
    });
  if (workerPrefixCache.size >= WORKER_PREFIX_CACHE_LIMIT) {
    const oldestKey = workerPrefixCache.keys().next().value;
    if (oldestKey !== undefined) {
      workerPrefixCache.delete(oldestKey);
    }
  }
  workerPrefixCache.set(tenantId, promise);
  return promise;
}

/**
 * Resolve the Workers for Platforms script a tenant's `dynamic_worker`
 * plugin dispatches to, or `undefined` if the stored name is invalid.
 */
export async function pluginWorkerDispatchName(
  tenantId: string,
  workerScript: string,
): Promise<string | undefined> {
  if (!tenantId || !PLUGIN_WORKER_SCRIPT_PATTERN.test(workerScript)) {
    return undefined;
  }
  return `${await pluginWorkerScriptPrefix(tenantId)}${workerScript}`;
}

/** Last four characters of a secret, for display only. */
export function pluginSecretHint(secret: string | undefined | null) {
  return secret && secret.length >= 8 ? secret.slice(-4) : undefined;
}
