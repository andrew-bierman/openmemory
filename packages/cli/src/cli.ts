import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import {
  createTokenProvider,
  credentialsPath,
  loginWithBrowser,
  loginWithDevice,
  logout,
  readCredentials,
} from "./auth/index";
import {
  BACKFILL_SOURCES,
  type BackfillSource,
  type CommandRunner,
  collect,
  planBackfill,
} from "./backfill/index";
import { DREAM_ACTIONS, type DreamAction, runDream } from "./dream";
import {
  createApi,
  defaultLedgerPath,
  loadItems,
  normalizeTags,
  type PluginHook,
  type PluginRuntime,
  runIngest,
  tagsProblem,
  undoIngest,
} from "./ingest/index";
import { printable } from "./ingest/errors";
import { MAX_TAG_CHARS, MAX_TAGS } from "./ingest/items";
import { runImportColabPatch } from "./colab-patch";
import {
  CLI_GRAPH_RELATIONSHIPS,
  normalizeRelationship,
  runHistory,
  runLenses,
  runLink,
  runNeighbors,
  runStats,
} from "./graph";
import {
  runBulkForget,
  runContext,
  runForget,
  runProfile,
  runRecall,
  runReinforce,
  runRemember,
  runShow,
} from "./memory";
import {
  PLUGIN_ACTIONS,
  PLUGIN_HOOKS,
  PLUGIN_RUNTIMES,
  runPluginCreate,
  runPluginDelete,
  runPluginList,
  runPluginTest,
  runPluginUpdate,
} from "./plugins";
import {
  CONFLICT_POLICIES,
  LENS_ACTIONS,
  MEMORY_LIST_ORDERS,
  MEMORY_LIST_SORTS,
  MEMORY_LIST_STATUSES,
  runExport,
  runLensAssign,
  runLensCreate,
  runLensDelete,
  runLensHidden,
  runLensPreview,
  runList,
  runRepair,
  runSandboxCreate,
  runSandboxDelete,
  runSandboxList,
  runSandboxPromote,
  runSnapshot,
  runSnapshotDelete,
  runSnapshotRestore,
  runUpdate,
  SANDBOX_ACTIONS,
  SNAPSHOT_ACTIONS,
  SNAPSHOT_RESTORE_MODES,
  UPDATE_RELATIONSHIPS,
} from "./workspace";
import {
  SKILL_ACTIONS,
  defaultSkillsDir,
  installSkills,
  listSkills,
  showSkill,
} from "./skill";
import {
  CliError,
  DEFAULT_BASE_URL,
  loginCommand,
  type IngestItem,
  type IngestSummary,
  MEMORY_TYPES,
  type MemoryType,
  type Runtime,
} from "./types";

const USAGE = `openmemory: sign in, ingest files, backfill history and consolidate memories

Usage: openmemory <command> [options]

  login                   Sign in with a code approved in any browser (works over SSH)
    --browser             Use a browser on this machine instead
    --port <n>            Callback port for --browser
  logout                  Revoke and remove the saved sign-in
  status                  Show the sign-in and check that the server accepts it

  remember <text|->       Store one memory ("-" reads it from stdin)
    --type <type>         ${MEMORY_TYPES.join(", ")} (default: fact)
    --tag <tag>           Add a tag (repeatable)
    --confidence <0-1>    How sure the statement is
    --importance <0-1>    How much it matters
    --valid-from <date>   When it starts to hold (2026-01-31 or 2026-01-31T09:00:00Z)
    --valid-until <date>  When it stops holding
  recall <query...>       Find relevant memories; each shows the id forget takes
    --limit <n>           At most n memories, 1 to 50 (default 10)
    --tag <tag>           Only memories with this tag (repeatable)
    --lens <id>           Stay inside this lens
    --as-of <date>        Memories that were valid then
    --include-historical  Also superseded and expired memories
    --hop-depth <1-3>     Graph traversal hop depth (1 to 3)
    --decay <model>       Temporal decay model: fademem, act_r, or none
    --half-life <7-365>   Temporal decay half-life in days (7 to 365)
    --semantic-weight <n> Vector relevance weight (0 to 1)
    --keyword-weight <n>  Lexical BM25 relevance weight (0 to 1)
    --graph-weight <n>    Graph PPR relevance weight (0 to 1)
    --explain             Include scoring breakdown in results
  context <query...>      Assemble profile + recalled memories ready for prompt injection
    --limit <n>           At most n memories, 1 to 30 (default 8)
    --no-profile          Omit the profile section
    --lens, --as-of, --include-historical, --hop-depth, --decay, --half-life,
    --semantic-weight, --keyword-weight, --graph-weight, --explain
  profile                 Show the stable and dynamic user profile summary
    --lens <id>           Scope the profile to this lens
    --as-of <date>        Profile valid as of this date/timestamp
  show <id>               Inspect one memory with metadata, signals and validity window
  history <id>            Show temporal revision history for a memory
    --limit <n>           At most n revisions, 1 to 200 (default 50)
  neighbors <id>          List one-hop graph edges incident to a memory
    --limit <n>           At most n edges, 1 to 100
    --rel <relationship>  Filter by relationship (${CLI_GRAPH_RELATIONSHIPS.slice(0, 6).join(", ")}, ...)
  link <src> <dst>        Create a typed graph edge between two memories
    --rel <relationship>  Relationship type (required)
    --weight <0-1>        Optional edge weight (0 to 1)
    --valid-from <date>   When the link starts to hold
    --valid-until <date>  When the link stops holding
  lenses                  List configured memory lenses and their filter rules
  lens [list|create|delete|assign|preview|hidden]  Manage and inspect lenses
    lens create <id>      Save a lens (--name, --match any|assigned, --include-tag,
                          --exclude-tag, --type, --consolidated)
    lens delete <id>      Delete a lens by id
    lens assign <id>      Assign memories (--include, --exclude, --clear; repeatable)
    lens preview [id]     Preview matching memories without saving (--match, --include-tag,
                          --exclude-tag, --type, --consolidated)
    lens hidden <id>      List memories hidden by a consolidated lens and their stand-ins
  plugin [list|create|update|delete|test]  Manage webhook and dynamic worker plugins
    plugin create <name>  Register a plugin (--runtime webhook|dynamic_worker,
                          --hook on_remember|on_recall|on_dream, --endpoint, --worker-script,
                          --description, --timeout, --secret, --disabled)
    plugin update <id>    Update a plugin (--name, --endpoint, --worker-script, --hook,
                          --enable|--disable, --timeout, --secret, --rotate-secret)
    plugin delete <id>    Delete a plugin by id
    plugin test <id>      Dry-run invoke a plugin with sample data (--hook <hook>)
  list                    Browse memories with keyset pagination and filters
    --limit <n>           At most n memories, 1 to 100 (default 25)
    --status <status>     ${MEMORY_LIST_STATUSES.join(", ")} (default: active)
    --type <type>         Filter by memory type
    --tag <tag>           Filter by tag
    --lens <id>           Stay inside this lens
    --q <text>            Filter by text substring
    --sort <field>        ${MEMORY_LIST_SORTS.join(", ")} (default: updated)
    --order <dir>         ${MEMORY_LIST_ORDERS.join(", ")} (default: desc)
    --cursor <token>      Keyset cursor from the previous page
  update <id> <text|->    Create a superseding, extending, or derived revision
    --rel <rel>           ${UPDATE_RELATIONSHIPS.join(", ")} (default: updates)
    --tag <tag>           Replace tags (repeatable)
    --confidence <0-1>    How sure the statement is
    --importance <0-1>    How much it matters
    --valid-from <date>   When it starts to hold
    --valid-until <date>  When it stops holding
  snapshot [list|create|restore|delete]  Manage safety snapshots
    snapshot create       Create a manual snapshot (--label <name>)
    snapshot restore <id> Restore a snapshot (--confirm-tenant <id>, --mode replace|merge,
                          --conflict-policy skip|overwrite|semantic_merge, --preview)
    snapshot delete <id>  Delete a snapshot
  sandbox [list|create|promote|delete]   Manage isolated graph sandboxes
    sandbox create <name> Fork the current graph into a new sandbox
    sandbox promote <id>  Merge sandbox changes back (--preview, --conflict-policy)
    sandbox delete <id>   Purge and delete a sandbox
  export                  Export the tenant graph (--profile gemini, --out <file>)
  repair                  Re-index live memories and purge stale semantic vectors
  stats                   Show knowledge-graph memory, edge and signal statistics
  forget <id> [id...| -]  Hide one or more memories from recall ("-" reads ids from stdin)
    --reason <text>       Why, up to 500 characters
  reinforce <id>          Record helpful/unhelpful feedback on a memory
    --helpful             Mark as helpful (default)
    --unhelpful           Mark as unhelpful/noisy
    --weight <0.05-1>     Optional EMA learning rate alpha
  import-colab-patch <file>  Apply latent edges and inspect review queue from Colab ML
    --dry-run             Preview without writing edges
    --out-config <file>   Save tuned MemoryLabConfig JSON for /lab import
  ingest <path...|->      Upload .jsonl memories, .md/.txt documents or directories
    --tag <tag>           Add a tag to every item (repeatable)
  backfill                Upload memories made from this machine's own history
    --source <list>       ${BACKFILL_SOURCES.join(",")} (default: all)
    --vault <dir>         Markdown vault (Obsidian) to import, with --source vault
    --github <user>       GitHub user (default: the account gh is signed in to)
    --since <YYYY-MM-DD>  Ignore older threads and pull requests
    --limit <n>           Upload at most n items, most recent first
    --out <file>          Write the items to a file for review and upload nothing
    --from <file>         Upload a reviewed file written by --out
    --yes                 Upload without asking (required without a terminal)
  undo <path...>          Forget what ingesting these paths created
    --backfill            Forget what backfill created instead
  dream [analyze]         Propose links, duplicates, outdated facts and procedures;
                          applies nothing
    --max-proposals <n>   Propose at most n changes, 1 to 50 (default 25)
    --ai                  Also ask the server's AI model (Pro plan)
  dream runs              List recent runs (--limit <n>, 1 to 100)
  dream apply <run-id>    Add what a run proposed. Never changes existing memories
    --proposal <id>       Apply only this proposal (repeatable)
  dream revert <run-id>   Undo a run
    --lens <id>           For every dream command: stay inside this lens
  collect                 Write local history digests for review; uploads nothing
    --out <dir>, --source <list>, --github <user>
  skill [install] [name]  Install the optional agent skill (default: openmemory)
    --dir <path>          Target skills directory (default: ~/.agents/skills)
    --dry-run             Report what would be written without writing
  skill list              List bundled agent skills
  skill show [name]       Print a bundled SKILL.md to stdout

dream apply and dream revert take --dry-run. ingest, backfill and undo take:
    --dry-run             Report what would happen and change nothing
    --ledger <file>       Progress file (makes reruns skip finished items)
    --concurrency <n>     Parallel uploads, 1 to 16 (default 4; not for undo)

Every command takes --url <origin>, --sandbox <id>, --json and --help.

Environment: OPENMEMORY_URL, OPENMEMORY_SANDBOX, OPENMEMORY_CONFIG_DIR, OPENMEMORY_ACCESS_TOKEN
`;

export type CliDeps = Partial<Runtime> & {
  stdin?: () => Promise<string>;
  /** Asks a yes/no question. Undefined when there is no terminal to ask on. */
  confirm?: (question: string) => Promise<boolean>;
  /** Overrides for reading local history. */
  home?: string;
  run?: CommandRunner;
};

const usageError = (message: string) =>
  new CliError(`${message}\nRun "openmemory --help" for usage.`, 2);

const GLOBAL_OPTIONS = {
  url: { type: "string" },
  sandbox: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const SANDBOX_ID_PATTERN = /^[a-z0-9]{12}$/;

function parseSandboxFlag(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!SANDBOX_ID_PATTERN.test(trimmed)) {
    throw usageError(
      "--sandbox must be a 12-character lowercase alphanumeric sandbox id",
    );
  }
  return trimmed;
}

function parse<T extends NonNullable<ParseArgsConfig["options"]>>(
  args: string[],
  options: T,
) {
  try {
    return parseArgs({
      args,
      options: { ...options, ...GLOBAL_OPTIONS },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw usageError((error as Error).message);
  }
}

function noPaths(positionals: string[]) {
  if (positionals.length)
    throw usageError(`Unexpected argument: ${positionals[0]}`);
}

function integer(name: string, value: string | undefined, max: number) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > max)
    throw usageError(`--${name} must be a whole number from 1 to ${max}`);
  return number;
}

const DATE =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** The API wants UTC ISO-8601, so a date or an offset time is converted. */
function parseDate(name: string, value: string | undefined) {
  if (value === undefined) return undefined;
  const date = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value,
  );
  // A day that does not exist, like 2026-02-30, would roll into the next month.
  const rolled =
    /^\d{4}-\d{2}-\d{2}/.test(value) &&
    !Number.isNaN(date.getTime()) &&
    new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !==
      value.slice(0, 10);
  if (!DATE.test(value) || Number.isNaN(date.getTime()) || rolled)
    throw usageError(
      `--${name} must be a date like 2026-01-31 or 2026-01-31T09:00:00Z`,
    );
  return date.toISOString();
}

function parseUnit(name: string, value: string | undefined) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number < 0 || number > 1)
    throw usageError(`--${name} must be a number from 0 to 1`);
  return number;
}

function integerInRange(
  name: string,
  value: string | undefined,
  min: number,
  max: number,
) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max)
    throw usageError(`--${name} must be a whole number from ${min} to ${max}`);
  return number;
}

function parseLensFlag(lens: string | undefined) {
  if (lens !== undefined && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(lens))
    throw usageError(
      "--lens must be 1 to 64 lowercase letters, digits, - or _",
    );
  return lens;
}

const SEARCH_TUNING_OPTIONS = {
  "hop-depth": { type: "string" },
  decay: { type: "string" },
  "half-life": { type: "string" },
  "semantic-weight": { type: "string" },
  "keyword-weight": { type: "string" },
  "graph-weight": { type: "string" },
} as const;

function parseSearchTuning(values: {
  "hop-depth"?: string;
  decay?: string;
  "half-life"?: string;
  "semantic-weight"?: string;
  "keyword-weight"?: string;
  "graph-weight"?: string;
}) {
  const hopDepth = integer("hop-depth", values["hop-depth"], 3);
  const decayModel = parseDecayModel(values.decay);
  const decayHalfLifeDays = integerInRange(
    "half-life",
    values["half-life"],
    7,
    365,
  );
  const semanticWeight = parseUnit(
    "semantic-weight",
    values["semantic-weight"],
  );
  const keywordWeight = parseUnit("keyword-weight", values["keyword-weight"]);
  const graphWeight = parseUnit("graph-weight", values["graph-weight"]);
  if (
    hopDepth === undefined &&
    decayModel === undefined &&
    decayHalfLifeDays === undefined &&
    semanticWeight === undefined &&
    keywordWeight === undefined &&
    graphWeight === undefined
  ) {
    return undefined;
  }
  return {
    ...(hopDepth !== undefined ? { hopDepth } : {}),
    ...(decayModel !== undefined ? { decayModel } : {}),
    ...(decayHalfLifeDays !== undefined ? { decayHalfLifeDays } : {}),
    ...(semanticWeight !== undefined ? { semanticWeight } : {}),
    ...(keywordWeight !== undefined ? { keywordWeight } : {}),
    ...(graphWeight !== undefined ? { graphWeight } : {}),
  };
}

function parseDecayModel(
  value: string | undefined,
): "fademem" | "act_r" | "none" | undefined {
  if (value === undefined) return undefined;
  if (value === "fademem" || value === "act_r" || value === "none")
    return value;
  throw usageError("--decay must be fademem, act_r, or none");
}

function parseTags(tags: string[] | undefined) {
  if (!tags) return undefined;
  if (tags.length > MAX_TAGS)
    throw usageError(`--tag accepts at most ${MAX_TAGS} tags`);
  if (tagsProblem(tags))
    throw usageError(`--tag must be 1 to ${MAX_TAG_CHARS} characters`);
  return normalizeTags(tags);
}

function parseSources(value: string | undefined) {
  if (value === undefined) return undefined;
  const names = value.split(",").map((name) => name.trim());
  for (const name of names)
    if (!(BACKFILL_SOURCES as readonly string[]).includes(name))
      throw usageError(
        `Unknown source "${name}". Use ${BACKFILL_SOURCES.join(", ")}.`,
      );
  return [...new Set(names)] as BackfillSource[];
}

function parseSince(value: string | undefined) {
  if (value === undefined) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  )
    throw usageError("--since must be a date like 2026-01-31");
  return value;
}

export function parseBaseUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usageError(`Not a valid server URL: ${value}`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw usageError("The server URL must use https (http only on localhost)");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw usageError(
      "The server URL must be an origin, like https://example.com",
    );
  return url.origin;
}

/** Reads back a file written by `backfill --out`, which a person may have edited. */
export function parsePlan(text: string): IngestItem[] {
  return text.split("\n").flatMap((line, index) => {
    if (!line.trim()) return [];
    const fail = (reason: string): never => {
      throw new CliError(`line ${index + 1}: ${reason}`);
    };
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line);
    } catch {
      return fail("not valid JSON");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return fail("must be a JSON object");
    const { kind, content, title, type, tags, metadata, identity } = value;
    if (kind !== "memory" && kind !== "source")
      return fail('kind must be "memory" or "source"');
    if (typeof content !== "string" || !content.trim())
      return fail("content must be a non-empty string");
    if (kind === "source" && (typeof title !== "string" || !title.trim()))
      return fail("a source needs a title");
    if (
      type !== undefined &&
      !(MEMORY_TYPES as readonly unknown[]).includes(type)
    )
      return fail(`unknown type ${printable(String(type), 80)}`);
    const tagProblem = tags === undefined ? undefined : tagsProblem(tags);
    if (tagProblem) return fail(tagProblem);
    if (
      metadata !== undefined &&
      (typeof metadata !== "object" ||
        metadata === null ||
        Array.isArray(metadata))
    )
      return fail("metadata must be an object");
    // Items that share an identity are uploaded once, so a blank one would
    // silently drop every line after the first.
    if (
      identity !== undefined &&
      (typeof identity !== "string" || !identity.trim())
    )
      return fail("identity must be a non-empty string");
    const item = value as IngestItem;
    if (tags !== undefined) item.tags = normalizeTags(tags as string[]);
    return [item];
  });
}

/** Different spellings of one path share a ledger, so run it once. */
const uniquePaths = (paths: string[]) => [
  ...new Map(
    paths.map((path) => [path === "-" ? path : resolve(path), path]),
  ).values(),
];

/**
 * The account a token belongs to, read from the token without checking it: this
 * only keeps ledgers apart, and the server decides what the token may do.
 */
function accountOf(runtime: Runtime): string | undefined {
  const token =
    runtime.env.OPENMEMORY_ACCESS_TOKEN ||
    readCredentials(runtime)?.accessToken;
  try {
    const payload = Buffer.from(token?.split(".")[1] ?? "", "base64url");
    const { sub } = JSON.parse(payload.toString("utf8"));
    return typeof sub === "string" && sub ? sub : undefined;
  } catch {
    return undefined;
  }
}

function describe(summary: IngestSummary, dryRun: boolean) {
  const { total, skipped, imported, failed, stopped } = summary;
  if (dryRun)
    return `Dry run: ${total} items, ${skipped} already uploaded, ${total - skipped} to upload.`;
  return [
    `${imported} uploaded, ${skipped} already uploaded, ${failed} failed, of ${total}.`,
    ...(stopped ? [`Stopped early: ${stopped}`] : []),
  ].join("\n");
}

/** Runs one command and returns the process exit code. */
export async function runCli(
  argv: string[],
  deps: CliDeps = {},
): Promise<number> {
  const err = deps.err ?? ((line: string) => console.error(line));
  try {
    return await dispatch(argv, { ...deps, err });
  } catch (error) {
    if (!(error instanceof CliError)) {
      err(`openmemory: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
    err(`openmemory: ${error.message}`);
    return error.exitCode;
  }
}

async function dispatch(argv: string[], deps: CliDeps): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [command, ...args] = argv;
  if (!command || ["help", "--help", "-h"].includes(command)) {
    (command ? out : err)(USAGE);
    return command ? 0 : 2;
  }
  if (command === "--version" || command === "version") {
    out(packageJson.version);
    return 0;
  }

  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const runtimeAt = (baseUrl: string, sandboxId?: string): Runtime => ({
    baseUrl: parseBaseUrl(baseUrl),
    configDir:
      deps.configDir ??
      (env.OPENMEMORY_CONFIG_DIR || join(home, ".config", "openmemory")),
    ...(sandboxId ? { sandboxId } : {}),
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    env,
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? ((ms) => Bun.sleep(ms)),
    out,
    err,
  });
  const chosenUrl = (url: string | undefined) =>
    url ?? deps.baseUrl ?? (env.OPENMEMORY_URL || undefined);
  const chosenSandbox = (sandbox: string | undefined, ignoreSandbox = false) =>
    ignoreSandbox
      ? undefined
      : parseSandboxFlag(
          sandbox ?? deps.sandboxId ?? (env.OPENMEMORY_SANDBOX?.trim() || undefined),
        );
  /** Without an explicit server, commands use the one that was signed in to. */
  const runtimeFor = (
    url: string | undefined,
    sandbox?: string,
    options?: { ignoreSandbox?: boolean },
  ): Runtime => {
    const chosen = chosenUrl(url);
    const sandboxId = chosenSandbox(sandbox, options?.ignoreSandbox);
    const runtime = runtimeAt(chosen ?? DEFAULT_BASE_URL, sandboxId);
    if (chosen !== undefined || env.OPENMEMORY_ACCESS_TOKEN) return runtime;
    const saved = readCredentials(runtime);
    return saved ? runtimeAt(saved.baseUrl, sandboxId) : runtime;
  };
  const print = (json: boolean | undefined, data: unknown, text: string) =>
    out(json ? JSON.stringify(data) : text);
  const apiFor = (runtime: Runtime) =>
    createApi(runtime, createTokenProvider(runtime));
  const backfillLedger = (runtime: Runtime) =>
    defaultLedgerPath([join(runtime.configDir, "backfill")], runtime);

  switch (command) {
    case "login": {
      const { values, positionals } = parse(args, {
        browser: { type: "boolean" },
        port: { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      if (values.port && !values.browser)
        throw usageError("--port only applies to --browser");
      const port = integer("port", values.port, 65_535);
      const runtime = runtimeAt(chosenUrl(values.url) ?? DEFAULT_BASE_URL);
      const credentials = values.browser
        ? await loginWithBrowser(runtime, { port })
        : await loginWithDevice(runtime);
      const path = credentialsPath(runtime);
      print(
        values.json,
        { baseUrl: credentials.baseUrl, credentialsPath: path },
        `Signed in to ${credentials.baseUrl}. Credentials saved to ${path}.`,
      );
      if (runtime.env.OPENMEMORY_ACCESS_TOKEN)
        err(
          "OPENMEMORY_ACCESS_TOKEN is set and is used instead of this sign-in.",
        );
      return 0;
    }

    case "logout": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      noPaths(positionals);
      let runtime: Runtime;
      try {
        runtime = runtimeFor(values.url, undefined, { ignoreSandbox: true });
      } catch (error) {
        if (chosenUrl(values.url) !== undefined) throw error;
        // A damaged file does not say which server it is for, and signing out
        // has to remove it all the same.
        runtime = runtimeAt(DEFAULT_BASE_URL);
      }
      const result = await logout(runtime);
      print(
        values.json,
        result,
        !result.removed
          ? "Not signed in."
          : result.revoked
            ? "Signed out."
            : "Signed out here, but the server did not confirm revocation. Disconnect the CLI from the dashboard settings too.",
      );
      return 0;
    }

    case "status": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      noPaths(positionals);
      const runtime = runtimeFor(values.url, values.sandbox);
      const fromEnv = Boolean(env.OPENMEMORY_ACCESS_TOKEN);
      if (!fromEnv && !readCredentials(runtime))
        throw new CliError(
          `Not signed in to ${runtime.baseUrl}. Run: ${loginCommand(runtime.baseUrl)}`,
        );
      await apiFor(runtime).readiness();
      const auth = fromEnv ? "OPENMEMORY_ACCESS_TOKEN" : "saved sign-in";
      print(
        values.json,
        { ok: true, baseUrl: runtime.baseUrl, auth },
        `Signed in to ${runtime.baseUrl} (${auth}).`,
      );
      return 0;
    }

    case "remember": {
      const { values, positionals } = parse(args, {
        type: { type: "string" },
        tag: { type: "string", multiple: true },
        confidence: { type: "string" },
        importance: { type: "string" },
        "valid-from": { type: "string" },
        "valid-until": { type: "string" },
      });
      if (values.help) break;
      if (!positionals.length)
        throw usageError("remember needs the text to store, or - for stdin");
      if (
        values.type !== undefined &&
        !(MEMORY_TYPES as readonly string[]).includes(values.type)
      )
        throw usageError(`--type must be one of ${MEMORY_TYPES.join(", ")}`);
      const validFrom = parseDate("valid-from", values["valid-from"]);
      const validUntil = parseDate("valid-until", values["valid-until"]);
      if (validFrom && validUntil && validUntil <= validFrom)
        throw usageError("--valid-until must be after --valid-from");
      const content = (
        positionals.length === 1 && positionals[0] === "-"
          ? await (deps.stdin ?? (() => Bun.stdin.text()))()
          : positionals.join(" ")
      ).trim();
      if (!content) throw usageError("The memory text is empty");
      if (content.length > 200_000)
        throw usageError("The memory text is over 200000 characters");
      const { data, text } = await runRemember(apiFor(runtimeFor(values.url, values.sandbox)), {
        content,
        type: values.type as MemoryType | undefined,
        tags: parseTags(values.tag),
        confidence: parseUnit("confidence", values.confidence),
        importance: parseUnit("importance", values.importance),
        validFrom,
        validUntil,
      });
      print(values.json, data, text);
      return 0;
    }

    case "recall": {
      const { values, positionals } = parse(args, {
        limit: { type: "string" },
        tag: { type: "string", multiple: true },
        lens: { type: "string" },
        "as-of": { type: "string" },
        "include-historical": { type: "boolean" },
        ...SEARCH_TUNING_OPTIONS,
        explain: { type: "boolean" },
      });
      if (values.help) break;
      const query = positionals.join(" ").trim();
      if (!query) throw usageError("recall needs a query");
      if (query.length > 4_000)
        throw usageError("The query is over 4000 characters");
      const lens = parseLensFlag(values.lens);
      const tuning = parseSearchTuning(values);
      const { data, text } = await runRecall(apiFor(runtimeFor(values.url, values.sandbox)), {
        q: query,
        limit: integer("limit", values.limit, 50),
        tags: parseTags(values.tag),
        includeHistorical: values["include-historical"],
        asOf: parseDate("as-of", values["as-of"]),
        lens,
        ...(values.explain ? { explain: true } : {}),
        ...(tuning ? { tuning } : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "context": {
      const { values, positionals } = parse(args, {
        limit: { type: "string" },
        lens: { type: "string" },
        "as-of": { type: "string" },
        "include-historical": { type: "boolean" },
        "no-profile": { type: "boolean" },
        ...SEARCH_TUNING_OPTIONS,
        explain: { type: "boolean" },
      });
      if (values.help) break;
      const query = positionals.join(" ").trim();
      if (!query) throw usageError("context needs a query");
      if (query.length > 4_000)
        throw usageError("The query is over 4000 characters");
      const lens = parseLensFlag(values.lens);
      const tuning = parseSearchTuning(values);
      const { data, text } = await runContext(apiFor(runtimeFor(values.url, values.sandbox)), {
        q: query,
        limit: integer("limit", values.limit, 30),
        includeProfile: !values["no-profile"],
        includeHistorical: values["include-historical"],
        asOf: parseDate("as-of", values["as-of"]),
        lens,
        ...(values.explain ? { explain: true } : {}),
        ...(tuning ? { tuning } : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "profile": {
      const { values, positionals } = parse(args, {
        lens: { type: "string" },
        "as-of": { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      const lens = parseLensFlag(values.lens);
      const asOf = parseDate("as-of", values["as-of"]);
      const { data, text } = await runProfile(
        apiFor(runtimeFor(values.url, values.sandbox)),
        { lens, ...(asOf ? { asOf } : {}) },
      );
      print(values.json, data, text);
      return 0;
    }

    case "show": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      if (positionals.length !== 1)
        throw usageError("show needs exactly one memory id");
      const { data, text } = await runShow(
        apiFor(runtimeFor(values.url, values.sandbox)),
        positionals[0],
      );
      print(values.json, data, text);
      return 0;
    }

    case "history": {
      const { values, positionals } = parse(args, {
        limit: { type: "string" },
      });
      if (values.help) break;
      if (positionals.length !== 1)
        throw usageError("history needs exactly one memory id");
      const { data, text } = await runHistory(
        apiFor(runtimeFor(values.url, values.sandbox)),
        positionals[0],
        integer("limit", values.limit, 200),
      );
      print(values.json, data, text);
      return 0;
    }

    case "neighbors": {
      const { values, positionals } = parse(args, {
        limit: { type: "string" },
        rel: { type: "string" },
      });
      if (values.help) break;
      if (positionals.length !== 1)
        throw usageError("neighbors needs exactly one memory id");
      let relationship: ReturnType<typeof normalizeRelationship>;
      if (values.rel !== undefined) {
        relationship = normalizeRelationship(values.rel);
        if (!relationship) {
          throw usageError(
            `--rel must be one of ${CLI_GRAPH_RELATIONSHIPS.join(", ")}`,
          );
        }
      }
      const { data, text } = await runNeighbors(
        apiFor(runtimeFor(values.url, values.sandbox)),
        positionals[0],
        {
          limit: integer("limit", values.limit, 100),
          relationship,
        },
      );
      print(values.json, data, text);
      return 0;
    }

    case "link": {
      const { values, positionals } = parse(args, {
        rel: { type: "string" },
        weight: { type: "string" },
        "valid-from": { type: "string" },
        "valid-until": { type: "string" },
      });
      if (values.help) break;
      if (positionals.length !== 2)
        throw usageError("link needs exactly two memory ids: <src> <dst>");
      const [sourceId, targetId] = positionals;
      if (sourceId === targetId)
        throw usageError("link requires two distinct memory ids");
      if (!values.rel)
        throw usageError(
          `link requires --rel (${CLI_GRAPH_RELATIONSHIPS.join(", ")})`,
        );
      const relationship = normalizeRelationship(values.rel);
      if (!relationship)
        throw usageError(
          `--rel must be one of ${CLI_GRAPH_RELATIONSHIPS.join(", ")}`,
        );
      const validFrom = parseDate("valid-from", values["valid-from"]);
      const validUntil = parseDate("valid-until", values["valid-until"]);
      if (validFrom && validUntil && validUntil <= validFrom)
        throw usageError("--valid-until must be after --valid-from");
      const weight = parseUnit("weight", values.weight);
      const { data, text } = await runLink(apiFor(runtimeFor(values.url, values.sandbox)), {
        sourceId,
        targetId,
        relationship,
        ...(weight !== undefined ? { weight } : {}),
        ...(validFrom !== undefined ? { validFrom } : {}),
        ...(validUntil !== undefined ? { validUntil } : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "lenses": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      noPaths(positionals);
      const { data, text } = await runLenses(apiFor(runtimeFor(values.url, values.sandbox)));
      print(values.json, data, text);
      return 0;
    }

    case "lens": {
      const { values, positionals } = parse(args, {
        name: { type: "string" },
        description: { type: "string" },
        match: { type: "string" },
        "include-tag": { type: "string", multiple: true },
        "exclude-tag": { type: "string", multiple: true },
        type: { type: "string", multiple: true },
        consolidated: { type: "boolean" },
        include: { type: "string", multiple: true },
        exclude: { type: "string", multiple: true },
        clear: { type: "string", multiple: true },
      });
      if (values.help) break;
      const [rawAction = "list", ...rest] = positionals;
      if (!(LENS_ACTIONS as readonly string[]).includes(rawAction)) {
        throw usageError(
          `Unknown lens command "${rawAction}". Use ${LENS_ACTIONS.join(", ")}.`,
        );
      }
      const api = apiFor(runtimeFor(values.url, values.sandbox));
      if (rawAction === "list") {
        noPaths(rest);
        const { data, text } = await runLenses(api);
        print(values.json, data, text);
        return 0;
      }
      if (rawAction === "preview") {
        if (rest.length > 1) {
          throw usageError("lens preview accepts at most one optional lens id");
        }
        const previewId = rest[0] ? parseLensFlag(rest[0]) : undefined;
        if (
          values.match !== undefined &&
          values.match !== "any" &&
          values.match !== "assigned"
        ) {
          throw usageError("--match must be any or assigned");
        }
        if (values.type) {
          for (const t of values.type) {
            if (!(MEMORY_TYPES as readonly string[]).includes(t)) {
              throw usageError(
                `--type must be one of ${MEMORY_TYPES.join(", ")}`,
              );
            }
          }
        }
        const includeTags = parseTags(values["include-tag"]);
        const excludeTags = parseTags(values["exclude-tag"]);
        const { data, text } = await runLensPreview(api, {
          ...(previewId !== undefined ? { id: previewId } : {}),
          ...(values.name !== undefined ? { name: values.name } : {}),
          ...(values.description !== undefined
            ? { description: values.description }
            : {}),
          ...(values.match !== undefined
            ? { match: values.match as "any" | "assigned" }
            : {}),
          ...(includeTags !== undefined ? { includeTags } : {}),
          ...(excludeTags !== undefined ? { excludeTags } : {}),
          ...(values.type?.length ? { types: values.type as MemoryType[] } : {}),
          ...(values.consolidated ? { consolidated: true } : {}),
        });
        print(values.json, data, text);
        return 0;
      }
      if (rest.length !== 1) {
        throw usageError(`lens ${rawAction} needs exactly one lens id`);
      }
      const lensId = parseLensFlag(rest[0])!;
      if (rawAction === "hidden") {
        const { data, text } = await runLensHidden(api, lensId);
        print(values.json, data, text);
        return 0;
      }
      if (rawAction === "delete") {
        const { data, text } = await runLensDelete(api, lensId);
        print(values.json, data, text);
        return 0;
      }
      if (rawAction === "assign") {
        const include = values.include;
        const exclude = values.exclude;
        const clear = values.clear;
        if (!include?.length && !exclude?.length && !clear?.length) {
          throw usageError(
            "lens assign requires at least one --include, --exclude, or --clear memory id",
          );
        }
        const { data, text } = await runLensAssign(api, lensId, {
          ...(include?.length ? { include } : {}),
          ...(exclude?.length ? { exclude } : {}),
          ...(clear?.length ? { clear } : {}),
        });
        print(values.json, data, text);
        return 0;
      }
      if (
        values.match !== undefined &&
        values.match !== "any" &&
        values.match !== "assigned"
      ) {
        throw usageError("--match must be any or assigned");
      }
      if (values.type) {
        for (const t of values.type) {
          if (!(MEMORY_TYPES as readonly string[]).includes(t)) {
            throw usageError(`--type must be one of ${MEMORY_TYPES.join(", ")}`);
          }
        }
      }
      const includeTags = parseTags(values["include-tag"]);
      const excludeTags = parseTags(values["exclude-tag"]);
      const { data, text } = await runLensCreate(api, lensId, {
        ...(values.name !== undefined ? { name: values.name } : {}),
        ...(values.description !== undefined
          ? { description: values.description }
          : {}),
        ...(values.match !== undefined
          ? { match: values.match as "any" | "assigned" }
          : {}),
        ...(includeTags !== undefined ? { includeTags } : {}),
        ...(excludeTags !== undefined ? { excludeTags } : {}),
        ...(values.type?.length ? { types: values.type as MemoryType[] } : {}),
        ...(values.consolidated ? { consolidated: true } : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "plugin": {
      const { values, positionals } = parse(args, {
        name: { type: "string" },
        description: { type: "string" },
        runtime: { type: "string" },
        endpoint: { type: "string" },
        "worker-script": { type: "string" },
        hook: { type: "string", multiple: true },
        timeout: { type: "string" },
        secret: { type: "string" },
        disabled: { type: "boolean" },
        enable: { type: "boolean" },
        disable: { type: "boolean" },
        "rotate-secret": { type: "boolean" },
      });
      if (values.help) break;
      if (values.sandbox) {
        throw usageError("plugin commands cannot be used with --sandbox");
      }
      const [rawAction = "list", ...rest] = positionals;
      if (!(PLUGIN_ACTIONS as readonly string[]).includes(rawAction)) {
        throw usageError(
          `Unknown plugin command "${rawAction}". Use ${PLUGIN_ACTIONS.join(", ")}.`,
        );
      }
      const api = apiFor(runtimeFor(values.url, values.sandbox));
      if (rawAction === "list") {
        noPaths(rest);
        const { data, text } = await runPluginList(api);
        print(values.json, data, text);
        return 0;
      }
      const parseHooks = (raw?: string[]): PluginHook[] | undefined => {
        if (!raw?.length) return undefined;
        const hooks: PluginHook[] = [];
        for (const item of raw) {
          for (const part of item.split(",")) {
            const trimmed = part.trim();
            if (!trimmed) continue;
            if (!(PLUGIN_HOOKS as readonly string[]).includes(trimmed)) {
              throw usageError(
                `--hook must be one of ${PLUGIN_HOOKS.join(", ")}`,
              );
            }
            if (!hooks.includes(trimmed as PluginHook)) {
              hooks.push(trimmed as PluginHook);
            }
          }
        }
        return hooks.length ? hooks : undefined;
      };
      const parseTimeout = (raw?: string): number | undefined => {
        if (raw === undefined) return undefined;
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 100 || parsed > 3_000) {
          throw usageError("--timeout must be an integer between 100 and 3000");
        }
        return parsed;
      };

      if (rawAction === "create") {
        const name = rest.join(" ").trim();
        if (!name) {
          throw usageError("plugin create needs a plugin name");
        }
        const runtime = (values.runtime ?? "webhook") as PluginRuntime;
        if (!(PLUGIN_RUNTIMES as readonly string[]).includes(runtime)) {
          throw usageError(
            `--runtime must be one of ${PLUGIN_RUNTIMES.join(", ")}`,
          );
        }
        const hooks = parseHooks(values.hook);
        if (!hooks?.length) {
          throw usageError(
            `plugin create requires at least one --hook (${PLUGIN_HOOKS.join(", ")})`,
          );
        }
        if (runtime === "webhook" && !values.endpoint) {
          throw usageError("webhook plugins require --endpoint <url>");
        }
        if (runtime === "dynamic_worker" && !values["worker-script"]) {
          throw usageError(
            "dynamic_worker plugins require --worker-script <name>",
          );
        }
        const timeoutMs = parseTimeout(values.timeout);
        const { data, text } = await runPluginCreate(api, {
          name,
          runtime,
          hooks,
          ...(values.description !== undefined
            ? { description: values.description }
            : {}),
          ...(values.endpoint !== undefined
            ? { endpointUrl: values.endpoint }
            : {}),
          ...(values["worker-script"] !== undefined
            ? { workerScript: values["worker-script"] }
            : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(values.secret !== undefined
            ? { signingSecret: values.secret }
            : {}),
          ...(values.disabled ? { enabled: false } : {}),
        });
        print(values.json, data, text);
        return 0;
      }

      if (rest.length !== 1) {
        throw usageError(`plugin ${rawAction} needs exactly one plugin id`);
      }
      const pluginId = rest[0]!;
      if (rawAction === "delete") {
        const { data, text } = await runPluginDelete(api, pluginId);
        print(values.json, data, text);
        return 0;
      }
      if (rawAction === "test") {
        const hooks = parseHooks(values.hook);
        if (hooks && hooks.length > 1) {
          throw usageError("plugin test accepts at most one --hook");
        }
        const { data, text } = await runPluginTest(
          api,
          pluginId,
          hooks?.[0] ? { hook: hooks[0] } : {},
        );
        print(values.json, data, text);
        return 0;
      }

      if (values.enable && values.disable) {
        throw usageError("pass either --enable or --disable, not both");
      }
      if (
        values.runtime !== undefined &&
        !(PLUGIN_RUNTIMES as readonly string[]).includes(values.runtime)
      ) {
        throw usageError(
          `--runtime must be one of ${PLUGIN_RUNTIMES.join(", ")}`,
        );
      }
      const hooks = parseHooks(values.hook);
      const timeoutMs = parseTimeout(values.timeout);
      const patch = {
        ...(values.name !== undefined ? { name: values.name } : {}),
        ...(values.description !== undefined
          ? { description: values.description }
          : {}),
        ...(values.runtime !== undefined
          ? { runtime: values.runtime as PluginRuntime }
          : {}),
        ...(values.endpoint !== undefined
          ? { endpointUrl: values.endpoint }
          : {}),
        ...(values["worker-script"] !== undefined
          ? { workerScript: values["worker-script"] }
          : {}),
        ...(hooks ? { hooks } : {}),
        ...(values.enable ? { enabled: true } : {}),
        ...(values.disable ? { enabled: false } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(values.secret !== undefined ? { signingSecret: values.secret } : {}),
        ...(values["rotate-secret"] ? { rotateSigningSecret: true } : {}),
      };
      if (Object.keys(patch).length === 0) {
        throw usageError(
          "plugin update requires at least one flag (--name, --endpoint, --hook, --enable/--disable, --timeout, --secret, or --rotate-secret)",
        );
      }
      const { data, text } = await runPluginUpdate(api, pluginId, patch);
      print(values.json, data, text);
      return 0;
    }

    case "list": {
      const { values, positionals } = parse(args, {
        limit: { type: "string" },
        status: { type: "string" },
        type: { type: "string" },
        tag: { type: "string" },
        lens: { type: "string" },
        q: { type: "string" },
        sort: { type: "string" },
        order: { type: "string" },
        cursor: { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      if (
        values.status !== undefined &&
        !(MEMORY_LIST_STATUSES as readonly string[]).includes(values.status)
      ) {
        throw usageError(
          `--status must be one of ${MEMORY_LIST_STATUSES.join(", ")}`,
        );
      }
      if (
        values.type !== undefined &&
        !(MEMORY_TYPES as readonly string[]).includes(values.type)
      ) {
        throw usageError(`--type must be one of ${MEMORY_TYPES.join(", ")}`);
      }
      if (
        values.sort !== undefined &&
        !(MEMORY_LIST_SORTS as readonly string[]).includes(values.sort)
      ) {
        throw usageError(
          `--sort must be one of ${MEMORY_LIST_SORTS.join(", ")}`,
        );
      }
      if (
        values.order !== undefined &&
        !(MEMORY_LIST_ORDERS as readonly string[]).includes(values.order)
      ) {
        throw usageError(
          `--order must be one of ${MEMORY_LIST_ORDERS.join(", ")}`,
        );
      }
      const tag = values.tag !== undefined ? parseTags([values.tag])?.[0] : undefined;
      const lens = parseLensFlag(values.lens);
      const { data, text } = await runList(apiFor(runtimeFor(values.url, values.sandbox)), {
        limit: integer("limit", values.limit, 100),
        status: values.status as (typeof MEMORY_LIST_STATUSES)[number] | undefined,
        type: values.type as MemoryType | undefined,
        tag,
        lens,
        q: values.q?.trim() || undefined,
        sort: values.sort as (typeof MEMORY_LIST_SORTS)[number] | undefined,
        order: values.order as (typeof MEMORY_LIST_ORDERS)[number] | undefined,
        cursor: values.cursor,
      });
      print(values.json, data, text);
      return 0;
    }

    case "update": {
      const { values, positionals } = parse(args, {
        rel: { type: "string" },
        tag: { type: "string", multiple: true },
        confidence: { type: "string" },
        importance: { type: "string" },
        "valid-from": { type: "string" },
        "valid-until": { type: "string" },
      });
      if (values.help) break;
      const [id, ...contentParts] = positionals;
      if (!id || contentParts.length === 0) {
        throw usageError("update needs <id> and the new text, or - for stdin");
      }
      if (
        values.rel !== undefined &&
        !(UPDATE_RELATIONSHIPS as readonly string[]).includes(values.rel)
      ) {
        throw usageError(
          `--rel must be one of ${UPDATE_RELATIONSHIPS.join(", ")}`,
        );
      }
      const validFrom = parseDate("valid-from", values["valid-from"]);
      const validUntil = parseDate("valid-until", values["valid-until"]);
      if (validFrom && validUntil && validUntil <= validFrom) {
        throw usageError("--valid-until must be after --valid-from");
      }
      const content = (
        contentParts.length === 1 && contentParts[0] === "-"
          ? await (deps.stdin ?? (() => Bun.stdin.text()))()
          : contentParts.join(" ")
      ).trim();
      if (!content) throw usageError("The memory text is empty");
      if (content.length > 200_000) {
        throw usageError("The memory text is over 200000 characters");
      }
      const { data, text } = await runUpdate(
        apiFor(runtimeFor(values.url, values.sandbox)),
        id,
        {
          content,
          relationship: values.rel as
            | (typeof UPDATE_RELATIONSHIPS)[number]
            | undefined,
          tags: parseTags(values.tag),
          confidence: parseUnit("confidence", values.confidence),
          importance: parseUnit("importance", values.importance),
          validFrom,
          validUntil,
        },
      );
      print(values.json, data, text);
      return 0;
    }

    case "snapshot": {
      const { values, positionals } = parse(args, {
        label: { type: "string" },
        "confirm-tenant": { type: "string" },
        mode: { type: "string" },
        "conflict-policy": { type: "string" },
        preview: { type: "boolean" },
      });
      if (values.help) break;
      if (values.sandbox !== undefined) {
        throw usageError("--sandbox does not apply to snapshot management");
      }
      const [rawAction = "list", ...rest] = positionals;
      if (!(SNAPSHOT_ACTIONS as readonly string[]).includes(rawAction)) {
        throw usageError(
          `Unknown snapshot command "${rawAction}". Use ${SNAPSHOT_ACTIONS.join(", ")}.`,
        );
      }
      const api = apiFor(
        runtimeFor(values.url, undefined, { ignoreSandbox: true }),
      );
      if (rawAction === "list" || rawAction === "create") {
        noPaths(rest);
        const label = values.label?.trim();
        if (rawAction === "list" && values.label !== undefined) {
          throw usageError("--label only applies to snapshot create");
        }
        if (values.label !== undefined && (!label || label.length > 120)) {
          throw usageError("--label must be 1 to 120 characters");
        }
        const { data, text } = await runSnapshot(api, rawAction, label);
        print(values.json, data, text);
        return 0;
      }
      if (rest.length !== 1) {
        throw usageError(`snapshot ${rawAction} needs exactly one snapshot id`);
      }
      const snapshotId = rest[0]!;
      if (rawAction === "delete") {
        const { data, text } = await runSnapshotDelete(api, snapshotId);
        print(values.json, data, text);
        return 0;
      }
      const confirmTenantId = values["confirm-tenant"]?.trim();
      if (!confirmTenantId) {
        throw usageError(
          "snapshot restore requires --confirm-tenant <tenantId>",
        );
      }
      if (
        values.mode !== undefined &&
        !(SNAPSHOT_RESTORE_MODES as readonly string[]).includes(values.mode)
      ) {
        throw usageError(
          `--mode must be one of ${SNAPSHOT_RESTORE_MODES.join(", ")}`,
        );
      }
      if (
        values["conflict-policy"] !== undefined &&
        !(CONFLICT_POLICIES as readonly string[]).includes(
          values["conflict-policy"],
        )
      ) {
        throw usageError(
          `--conflict-policy must be one of ${CONFLICT_POLICIES.join(", ")}`,
        );
      }
      const { data, text } = await runSnapshotRestore(api, snapshotId, {
        confirmTenantId,
        ...(values.preview ? { preview: true } : {}),
        ...(values.mode
          ? { mode: values.mode as (typeof SNAPSHOT_RESTORE_MODES)[number] }
          : {}),
        ...(values["conflict-policy"]
          ? {
              conflictPolicy: values[
                "conflict-policy"
              ] as (typeof CONFLICT_POLICIES)[number],
            }
          : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "sandbox": {
      const { values, positionals } = parse(args, {
        preview: { type: "boolean" },
        "conflict-policy": { type: "string" },
      });
      if (values.help) break;
      if (values.sandbox !== undefined) {
        throw usageError("--sandbox does not apply to sandbox management");
      }
      const [rawAction = "list", ...rest] = positionals;
      if (!(SANDBOX_ACTIONS as readonly string[]).includes(rawAction)) {
        throw usageError(
          `Unknown sandbox command "${rawAction}". Use ${SANDBOX_ACTIONS.join(", ")}.`,
        );
      }
      const api = apiFor(
        runtimeFor(values.url, undefined, { ignoreSandbox: true }),
      );
      if (rawAction === "list") {
        noPaths(rest);
        const { data, text } = await runSandboxList(api);
        print(values.json, data, text);
        return 0;
      }
      if (rawAction === "create") {
        const name = rest.join(" ").trim();
        if (!name || name.length > 80) {
          throw usageError("sandbox create needs a name (1 to 80 characters)");
        }
        const { data, text } = await runSandboxCreate(api, name);
        print(values.json, data, text);
        return 0;
      }
      if (rest.length !== 1) {
        throw usageError(`sandbox ${rawAction} needs exactly one sandbox id`);
      }
      const sandboxId = parseSandboxFlag(rest[0])!;
      if (rawAction === "delete") {
        const { data, text } = await runSandboxDelete(api, sandboxId);
        print(values.json, data, text);
        return 0;
      }
      if (
        values["conflict-policy"] !== undefined &&
        !(CONFLICT_POLICIES as readonly string[]).includes(
          values["conflict-policy"],
        )
      ) {
        throw usageError(
          `--conflict-policy must be one of ${CONFLICT_POLICIES.join(", ")}`,
        );
      }
      const { data, text } = await runSandboxPromote(api, sandboxId, {
        ...(values.preview ? { preview: true } : {}),
        ...(values["conflict-policy"]
          ? {
              conflictPolicy: values[
                "conflict-policy"
              ] as (typeof CONFLICT_POLICIES)[number],
            }
          : {}),
      });
      print(values.json, data, text);
      return 0;
    }

    case "repair": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      noPaths(positionals);
      const { data, text } = await runRepair(
        apiFor(runtimeFor(values.url, values.sandbox)),
      );
      print(values.json, data, text);
      return 0;
    }

    case "export": {
      const { values, positionals } = parse(args, {
        profile: { type: "string" },
        out: { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      if (values.profile !== undefined && values.profile !== "gemini") {
        throw usageError('--profile must be "gemini" or omitted');
      }
      if (values.out === "-") {
        throw usageError("--out must be a file path, not -");
      }
      const { data, text } = await runExport(apiFor(runtimeFor(values.url, values.sandbox)), {
        profile: values.profile as "gemini" | undefined,
        outPath: values.out ? resolve(values.out) : undefined,
      });
      print(values.json, data, text);
      return 0;
    }

    case "stats": {
      const { values, positionals } = parse(args, {});
      if (values.help) break;
      noPaths(positionals);
      const { data, text } = await runStats(apiFor(runtimeFor(values.url, values.sandbox)));
      print(values.json, data, text);
      return 0;
    }

    case "forget": {
      const { values, positionals } = parse(args, {
        reason: { type: "string" },
      });
      if (values.help) break;
      if (positionals.length === 0)
        throw usageError("forget needs at least one memory id, or - for stdin");
      const reason = values.reason?.trim();
      if (values.reason !== undefined && (!reason || reason.length > 500))
        throw usageError("--reason must be 1 to 500 characters");
      const api = apiFor(runtimeFor(values.url, values.sandbox));
      if (positionals.length === 1 && positionals[0] !== "-") {
        const { data, text } = await runForget(api, positionals[0]!, reason);
        print(values.json, data, text);
        return 0;
      }
      const rawIds =
        positionals.length === 1 && positionals[0] === "-"
          ? (await (deps.stdin ?? (() => Bun.stdin.text()))())
              .split(/\s+/)
              .map((entry) => entry.trim())
              .filter(Boolean)
          : positionals;
      const ids = [...new Set(rawIds)];
      if (ids.length === 0)
        throw usageError("forget needs at least one memory id");
      if (ids.length > 500)
        throw usageError("forget accepts at most 500 memory ids per batch");
      const { data, text } = await runBulkForget(api, ids, reason);
      print(values.json, data, text);
      return 0;
    }

    case "reinforce": {
      const { values, positionals } = parse(args, {
        helpful: { type: "boolean", default: false },
        unhelpful: { type: "boolean", default: false },
        weight: { type: "string" },
      });
      if (values.help) break;
      if (positionals.length !== 1)
        throw usageError("reinforce needs exactly one memory id");
      if (values.helpful && values.unhelpful)
        throw usageError("pass either --helpful or --unhelpful, not both");
      const weight = parseUnit("weight", values.weight);
      if (weight !== undefined && weight < 0.05)
        throw usageError("--weight must be between 0.05 and 1");
      const helpful = !values.unhelpful;
      const { data, text } = await runReinforce(
        apiFor(runtimeFor(values.url, values.sandbox)),
        positionals[0],
        {
          helpful,
          ...(weight !== undefined ? { weight } : {}),
        },
      );
      print(values.json, data, text);
      return 0;
    }

    case "import-colab-patch": {
      const { values, positionals } = parse(args, {
        "dry-run": { type: "boolean" },
        "out-config": { type: "string" },
      });
      if (values.help) break;
      if (positionals.length !== 1)
        throw usageError("import-colab-patch needs exactly one patch file");
      const { data, text } = await runImportColabPatch(
        apiFor(runtimeFor(values.url, values.sandbox)),
        positionals[0],
        {
          dryRun: values["dry-run"],
          outConfig: values["out-config"],
        },
      );
      print(values.json, data, text);
      return 0;
    }

    case "ingest": {
      const { values, positionals } = parse(args, {
        tag: { type: "string", multiple: true },
        "dry-run": { type: "boolean" },
        ledger: { type: "string" },
        concurrency: { type: "string" },
      });
      if (values.help) break;
      if (!positionals.length)
        throw usageError("ingest needs a file, a directory or -");
      const concurrency = integer("concurrency", values.concurrency, 16);
      const runtime = runtimeFor(values.url, values.sandbox);
      const seen = new Set<string>();
      const load = (paths: string[]) =>
        loadItems(paths, {
          seen,
          tags: values.tag,
          stdin: deps.stdin ?? (() => Bun.stdin.text()),
        });
      // One ledger per path, so adding a path to the command, or undoing just
      // one, finds what each path already uploaded. Load all before sending any.
      const batches: { ledgerPath: string; items: IngestItem[] }[] = [];
      if (values.ledger !== undefined)
        batches.push({
          ledgerPath: values.ledger,
          items: await load(positionals),
        });
      else
        for (const path of uniquePaths(positionals)) {
          const items = await load([path]);
          // Every file in it was already loaded through an earlier path.
          if (!items.length) continue;
          batches.push({
            ledgerPath: defaultLedgerPath([path], runtime),
            items,
          });
        }
      const dryRun = values["dry-run"] ?? false;
      const api = apiFor(runtime);
      const summary: IngestSummary = {
        total: 0,
        skipped: 0,
        imported: 0,
        failed: 0,
      };
      for (const { ledgerPath, items } of batches) {
        const part = await runIngest(runtime, api, items, {
          ledgerPath,
          concurrency,
          dryRun,
          account: accountOf(runtime),
        });
        summary.total += part.total;
        summary.skipped += part.skipped;
        summary.imported += part.imported;
        summary.failed += part.failed;
        if (part.stopped !== undefined) {
          summary.stopped = part.stopped;
          break;
        }
      }
      print(values.json, summary, describe(summary, dryRun));
      return summary.failed || summary.stopped ? 1 : 0;
    }

    case "backfill": {
      const { values, positionals } = parse(args, {
        source: { type: "string" },
        vault: { type: "string" },
        github: { type: "string" },
        since: { type: "string" },
        limit: { type: "string" },
        out: { type: "string" },
        from: { type: "string" },
        yes: { type: "boolean", short: "y" },
        "dry-run": { type: "boolean" },
        ledger: { type: "string" },
        concurrency: { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      if (
        values.from !== undefined &&
        [
          values.source,
          values.vault,
          values.github,
          values.since,
          values.limit,
          values.out,
        ].some((value) => value !== undefined)
      )
        throw usageError(
          "--from uploads a reviewed file as it is, so it can't be combined with --source, --vault, --github, --since, --limit or --out",
        );
      const concurrency = integer("concurrency", values.concurrency, 16);
      const options = {
        sources: parseSources(values.source),
        vault: values.vault,
        githubUser: values.github,
        since: parseSince(values.since),
        limit: integer("limit", values.limit, 1_000_000),
      };
      const runtime = runtimeFor(values.url, values.sandbox);

      let items: IngestItem[];
      if (values.from === undefined) {
        const plan = await planBackfill({
          ...options,
          home,
          run: deps.run,
          now: runtime.now(),
          log: err,
        });
        items = plan.items;
        for (const reason of plan.skipped) err(`Skipped ${reason}`);
        for (const [source, count] of Object.entries(plan.counts))
          if (count) err(`${source}: ${count} items`);
        if (plan.redacted)
          err(
            `${plan.redacted} entries left out or cut: they may hold secrets`,
          );
      } else {
        try {
          items = parsePlan(readFileSync(values.from, "utf8"));
        } catch (error) {
          throw new CliError(`${values.from}: ${(error as Error).message}`);
        }
      }

      const dryRun = values["dry-run"] ?? false;
      if (values.out !== undefined && !dryRun) {
        const path = resolve(values.out);
        writeFileSync(
          path,
          items.map((item) => `${JSON.stringify(item)}\n`).join(""),
          { mode: 0o600 },
        );
        // `mode` only applies to a new file.
        chmodSync(path, 0o600);
        print(
          values.json,
          { items: items.length, path },
          `Wrote ${items.length} items to ${path}. Nothing was uploaded. After review, run: openmemory backfill --from ${values.out}`,
        );
        return 0;
      }
      if (!items.length) {
        print(
          values.json,
          { total: 0, skipped: 0, imported: 0, failed: 0 },
          "Nothing to backfill.",
        );
        return 0;
      }
      if (!dryRun && !values.yes) {
        const question = `Upload ${items.length} items from this machine to ${runtime.baseUrl}?`;
        const confirm = "confirm" in deps ? deps.confirm : terminalConfirm();
        if (!confirm)
          throw new CliError(
            `${question} Nothing was uploaded. Review with --out <file>, or pass --yes to upload without a terminal.`,
            2,
          );
        if (!(await confirm(question))) {
          err("Nothing was uploaded.");
          return 1;
        }
      }
      const summary = await runIngest(runtime, apiFor(runtime), items, {
        ledgerPath: values.ledger ?? backfillLedger(runtime),
        concurrency,
        dryRun,
        account: accountOf(runtime),
      });
      print(values.json, summary, describe(summary, dryRun));
      return summary.failed || summary.stopped ? 1 : 0;
    }

    case "undo": {
      const { values, positionals } = parse(args, {
        backfill: { type: "boolean" },
        "dry-run": { type: "boolean" },
        ledger: { type: "string" },
      });
      if (values.help) break;
      const targets = [
        positionals.length > 0,
        values.backfill,
        values.ledger !== undefined,
      ].filter(Boolean);
      if (targets.length !== 1)
        throw usageError(
          "undo needs one of: the ingested paths, --backfill or --ledger",
        );
      const runtime = runtimeFor(values.url, values.sandbox);
      const dryRun = values["dry-run"] ?? false;
      const ledgers =
        values.ledger !== undefined
          ? [values.ledger]
          : values.backfill
            ? [backfillLedger(runtime)]
            : uniquePaths(positionals).map((path) =>
                defaultLedgerPath([path], runtime),
              );
      // Every ledger is checked first, so one missing file cannot leave the
      // others half undone.
      const missing: string[] = [];
      for (const ledgerPath of ledgers)
        if (!(await Bun.file(ledgerPath).exists()))
          missing.push(printable(ledgerPath));
      if (missing.length > 0)
        throw new CliError(
          `Nothing to undo: no ledger at ${missing.join(", ")}`,
        );
      const api = apiFor(runtime);
      const result = {
        total: 0,
        forgotten: 0,
        missing: 0,
        failed: 0,
        withoutId: 0,
      };
      for (const ledgerPath of ledgers) {
        const part = await undoIngest(runtime, api, {
          ledgerPath,
          dryRun,
          account: accountOf(runtime),
        });
        result.total += part.total;
        result.forgotten += part.forgotten;
        result.missing += part.missing;
        result.failed += part.failed;
        result.withoutId += part.withoutId;
      }
      const old = result.withoutId
        ? ` ${result.withoutId} have no recorded id; forget those from the dashboard.`
        : "";
      print(
        values.json,
        result,
        dryRun
          ? `Dry run: ${result.total - result.withoutId} of ${result.total} uploaded items can be forgotten.${old}`
          : `Forgot ${result.forgotten}, ${result.missing} already gone, ${result.failed} failed, of ${result.total}.${old}`,
      );
      return result.failed ? 1 : 0;
    }

    case "dream": {
      const { values, positionals } = parse(args, {
        lens: { type: "string" },
        proposal: { type: "string", multiple: true },
        "max-proposals": { type: "string" },
        limit: { type: "string" },
        ai: { type: "boolean" },
        "dry-run": { type: "boolean" },
      });
      if (values.help) break;
      const [name = "analyze", ...rest] = positionals;
      if (!(DREAM_ACTIONS as readonly string[]).includes(name))
        throw usageError(
          `Unknown dream command "${name}". Use ${DREAM_ACTIONS.join(", ")}.`,
        );
      const action = name as DreamAction;
      const needsRun = action === "apply" || action === "revert";
      if (needsRun && !rest.length)
        throw usageError(`dream ${action} needs a run id`);
      noPaths(needsRun ? rest.slice(1) : rest);
      // Analyzing is itself a dry run, so the flag is accepted there.
      const allowed: Record<DreamAction, string[]> = {
        analyze: ["max-proposals", "ai", "dry-run"],
        runs: ["limit"],
        apply: ["proposal", "dry-run"],
        revert: ["dry-run"],
      };
      for (const option of [
        "proposal",
        "max-proposals",
        "limit",
        "ai",
        "dry-run",
      ] as const)
        if (values[option] !== undefined && !allowed[action].includes(option))
          throw usageError(`--${option} does not apply to dream ${action}`);
      if (
        values.lens !== undefined &&
        !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(values.lens)
      )
        throw usageError(
          "--lens must be 1 to 64 lowercase letters, digits, - or _",
        );
      const options = {
        runId: rest[0],
        lens: values.lens,
        proposalIds: values.proposal,
        maxProposals: integer("max-proposals", values["max-proposals"], 50),
        limit: integer("limit", values.limit, 100),
        useAi: values.ai,
        dryRun: values["dry-run"],
      };
      const { data, text } = await runDream(
        apiFor(runtimeFor(values.url, values.sandbox)),
        action,
        options,
      );
      print(values.json, data, text);
      return 0;
    }

    case "collect": {
      const { values, positionals } = parse(args, {
        out: { type: "string" },
        source: { type: "string" },
        github: { type: "string" },
      });
      if (values.help) break;
      noPaths(positionals);
      const sources = parseSources(values.source);
      if (sources?.includes("vault"))
        throw usageError(
          "collect has no vault digest; use backfill --source vault --vault <dir>",
        );
      const directory = resolve(
        values.out ?? join(home, ".cache", "openmemory-backfill", "digests"),
      );
      await collect({
        out: directory,
        sources,
        githubUser: values.github,
        home,
        run: deps.run,
        log: err,
      });
      print(
        values.json,
        { path: directory },
        `Digests written to ${directory}. Nothing was uploaded.`,
      );
      return 0;
    }

    case "skill": {
      const { values, positionals } = parse(args, {
        dir: { type: "string" },
        "dry-run": { type: "boolean" },
      });
      if (values.help) break;
      const [action = "install", ...rest] = positionals;
      if (!(SKILL_ACTIONS as readonly string[]).includes(action))
        throw usageError(
          `Unknown skill command "${action}". Use ${SKILL_ACTIONS.join(", ")}.`,
        );
      if (action === "list") {
        noPaths(rest);
        if (values.dir !== undefined)
          throw usageError("--dir does not apply to skill list");
        if (values["dry-run"])
          throw usageError("--dry-run does not apply to skill list");
        const { data, text } = listSkills();
        print(values.json, data, text);
        return 0;
      }
      if (action === "show") {
        if (rest.length > 1)
          throw usageError(`Unexpected argument: ${rest[1]}`);
        if (values.dir !== undefined)
          throw usageError("--dir does not apply to skill show");
        if (values["dry-run"])
          throw usageError("--dry-run does not apply to skill show");
        const { data, text } = showSkill(rest[0]);
        print(values.json, data, text);
        return 0;
      }
      if (rest.length > 1) throw usageError(`Unexpected argument: ${rest[1]}`);
      const dir = resolve(values.dir ?? defaultSkillsDir(home));
      const { data, text } = installSkills({
        name: rest[0],
        dir,
        dryRun: values["dry-run"],
      });
      print(values.json, data, text);
      return 0;
    }

    default:
      throw usageError(`Unknown command: ${command}`);
  }
  out(USAGE);
  return 0;
}

function terminalConfirm() {
  if (!process.stdin.isTTY) return undefined;
  return async (question: string) => {
    process.stderr.write(`${question} [y/N] `);
    for await (const line of console) return /^y(es)?$/i.test(line.trim());
    return false;
  };
}
