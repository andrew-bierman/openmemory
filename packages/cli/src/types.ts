/** Contracts shared by the auth, ingest and backfill modules. */

export const DEFAULT_BASE_URL = "https://openmemory.biermancollective.com";

/** What to type to sign in to this server: a bare login goes to the default one. */
export const loginCommand = (baseUrl: string) =>
  baseUrl === DEFAULT_BASE_URL
    ? "openmemory login"
    : `openmemory login --url ${baseUrl}`;

/** What the CLI asks for. `offline_access` is what yields a refresh token. */
export const CLI_SCOPE =
  "openid profile offline_access memory:read memory:write";

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/** Everything a command touches outside its arguments, so tests can replace it. */
export type Runtime = {
  baseUrl: string;
  configDir: string;
  /** Optional sandbox id sent as `x-openmemory-sandbox` on every API call. */
  sandboxId?: string;
  fetch: FetchLike;
  env: Record<string, string | undefined>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Results. Machine-readable with --json. */
  out: (line: string) => void;
  /** Progress, prompts and errors. */
  err: (line: string) => void;
};

/** An error whose message is meant for the person, printed without a stack. */
export class CliError extends Error {
  constructor(
    message: string,
    public readonly exitCode = 1,
  ) {
    super(message);
  }
}

/** Resolves a usable access token. `rejected` is one the API just refused. */
export type TokenProvider = (options?: {
  rejected?: string;
}) => Promise<string>;

export const MEMORY_TYPES = [
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
  "procedure",
] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** One atomic memory: POST /v1/memories. */
export type MemoryItem = {
  kind: "memory";
  content: string;
  type?: MemoryType;
  tags?: string[];
  metadata?: Record<string, unknown>;
  identity?: string;
};

/** One document the server splits into chunks: POST /v1/sources. */
export type SourceItem = {
  kind: "source";
  title: string;
  content: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  identity?: string;
};

/**
 * `identity` names what an item describes. Items that share one are uploaded
 * once, even if their wording changes between runs. It never leaves the machine.
 */
export type IngestItem = MemoryItem | SourceItem;

export type IngestSummary = {
  total: number;
  skipped: number;
  imported: number;
  failed: number;
  /** Set when the run stopped early, for example on an exhausted quota. */
  stopped?: string;
};
