import { basename } from "node:path";
import {
  CliError,
  type IngestItem,
  type IngestSummary,
  type Runtime,
} from "../types";
import type { Api } from "./api";
import {
  errorText,
  printable,
  RejectedError,
  StopError,
  UncertainError,
} from "./errors";
import { itemKey } from "./items";
import {
  type LedgerEntry,
  type LedgerView,
  openLedger,
  readLedger,
} from "./ledger";
import { interrupt, watchSignals } from "./signals";

const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 16;
const PROGRESS_EVERY = 25;
/** One lost reply is bad luck. Several in a row would mark every item. */
const MAX_UNCERTAIN_IN_A_ROW = 3;
const INTERRUPTED =
  "Interrupted. Run the same command again to continue where it stopped.";

const itemLabel = (item: IngestItem) =>
  printable(item.kind === "source" ? item.title : item.content, 80);

const mayBeStored = (entry: LedgerEntry | undefined) =>
  Boolean(entry?.uncertain && !entry.ids.length);

/** One server can hold several accounts, and each has its own memories. */
/**
 * Whose graph a ledger entry is in: the server, the account when known, and the
 * sandbox. What is stored in one graph is not stored in another.
 */
const ownerOf = (runtime: Runtime, account?: string) =>
  [
    runtime.baseUrl,
    ...(account ? [encodeURIComponent(account)] : []),
    ...(runtime.sandboxId ? [`sandbox=${runtime.sandboxId}`] : []),
  ].join("#");

function reportUnknownServer(
  runtime: Runtime,
  ledger: LedgerView,
  path: string,
) {
  if (ledger.serverUnknown) {
    runtime.err(
      `${printable(path)} does not record which server it belongs to; assuming ${printable(runtime.baseUrl)}.`,
    );
  }
}

/**
 * Runs `work` on up to `concurrency` entries at once. After a StopError, an
 * unexpected error or an interrupt no new entry starts, but those in flight
 * finish, so whatever they stored is recorded.
 */
async function runPool<T>(
  entries: T[],
  concurrency: number,
  work: (entry: T) => Promise<void>,
): Promise<{ stopped?: string; fatal?: unknown }> {
  const queue = entries.values();
  let stopped: string | undefined;
  const fatal: unknown[] = [];
  const worker = async () => {
    while (!interrupt.requested && !fatal.length && stopped === undefined) {
      const next = queue.next();
      if (next.done) return;
      try {
        await work(next.value);
      } catch (error) {
        if (error instanceof StopError) stopped ??= error.message;
        else fatal.push(error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, entries.length) }, worker),
  );
  if (interrupt.requested && (stopped !== undefined || !queue.next().done)) {
    stopped = INTERRUPTED;
  }
  return { stopped, fatal: fatal[0] };
}

function planIngest(
  runtime: Runtime,
  items: IngestItem[],
  ledger: LedgerView,
  path: string,
) {
  const seen = new Set<string>();
  const pending: Array<{ key: string; item: IngestItem }> = [];
  const unclear: Array<{ key: string; item: IngestItem }> = [];
  for (const item of items) {
    const key = itemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = ledger.entries.get(key);
    if (existing === undefined) {
      pending.push({ key, item });
    } else if (mayBeStored(existing)) {
      unclear.push({ key, item });
    }
  }

  reportUnknownServer(runtime, ledger, path);
  runtime.err(
    `${items.length} items, ${items.length - pending.length} already imported or duplicate, ${pending.length} to upload`,
  );
  if (unclear.length) {
    runtime.err(
      `${unclear.length} skipped because an earlier upload may or may not have been stored. Look for them in OpenMemory; to upload one again, delete its line from ${printable(path)}:`,
    );
    for (const { key, item } of unclear.slice(0, 10)) {
      runtime.err(`  ${key} ?  ${itemLabel(item)}`);
    }
    if (unclear.length > 10) {
      runtime.err(`  ... and ${unclear.length - 10} more lines ending in "?"`);
    }
  }
  return pending;
}

export async function runIngest(
  runtime: Runtime,
  api: Api,
  items: IngestItem[],
  options: {
    ledgerPath: string;
    concurrency?: number;
    dryRun?: boolean;
    account?: string;
  },
): Promise<IngestSummary> {
  const { ledgerPath } = options;
  const summary: IngestSummary = {
    total: items.length,
    skipped: 0,
    imported: 0,
    failed: 0,
  };
  if (options.dryRun) {
    const ledger = readLedger(ledgerPath, ownerOf(runtime, options.account));
    const pending = planIngest(runtime, items, ledger, ledgerPath);
    summary.skipped = items.length - pending.length;
    return summary;
  }

  const requested = Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY);
  const concurrency = Number.isNaN(requested)
    ? DEFAULT_CONCURRENCY
    : Math.min(Math.max(requested, 1), MAX_CONCURRENCY);
  const ledger = openLedger(ledgerPath, ownerOf(runtime, options.account));
  const unwatch = watchSignals();
  try {
    const pending = planIngest(runtime, items, ledger, ledgerPath);
    summary.skipped = items.length - pending.length;
    let uncertainInARow = 0;

    const { stopped, fatal } = await runPool(
      pending,
      concurrency,
      async ({ key, item }) => {
        ledger.begin(key);
        let ids: string[];
        try {
          ids = await (item.kind === "memory"
            ? api.createMemory(item)
            : api.createSource(item));
        } catch (error) {
          const uncertain =
            error instanceof UncertainError || !(error instanceof CliError);
          if (!uncertain) {
            ledger.abandon(key);
            if (!(error instanceof RejectedError)) throw error;
            summary.failed++;
            runtime.err(`failed: ${itemLabel(item)}: ${errorText(error)}`);
            return;
          }
          ledger.uncertain(key);
          summary.failed++;
          runtime.err(
            `unclear: ${itemLabel(item)}: ${errorText(error)}. It may have been stored, so it will not be sent again.`,
          );
          if (++uncertainInARow >= MAX_UNCERTAIN_IN_A_ROW) {
            throw new StopError(
              `Stopped after ${uncertainInARow} uploads in a row with an unclear result. Check the connection and the server, then run the same command again.`,
            );
          }
          return;
        }
        uncertainInARow = 0;
        try {
          ledger.stored(key, ids);
        } catch (error) {
          throw new CliError(
            `Stored ${itemLabel(item)} as ${ids.join(" ")}, but could not record it. ${errorText(error)}`,
          );
        }
        summary.imported++;
        if (summary.imported % PROGRESS_EVERY === 0) {
          runtime.err(`uploaded ${summary.imported}/${pending.length}`);
        }
      },
    );

    if (stopped !== undefined) summary.stopped = stopped;
    const left = pending.length - summary.imported - summary.failed;
    runtime.err(
      `${summary.imported} uploaded, ${summary.failed} failed${left ? `, ${left} left for the next run` : ""}`,
    );
    if (fatal !== undefined) throw fatal;
    return summary;
  } finally {
    unwatch();
    ledger.close();
  }
}

/** Counts are ledger entries; one entry can hold every chunk of a document. */
export type UndoSummary = {
  total: number;
  forgotten: number;
  missing: number;
  failed: number;
  withoutId: number;
};

export async function undoIngest(
  runtime: Runtime,
  api: Api,
  options: { ledgerPath: string; dryRun?: boolean; account?: string },
): Promise<UndoSummary> {
  const { ledgerPath, dryRun } = options;
  const name = printable(ledgerPath);
  if (!(await Bun.file(ledgerPath).exists())) {
    throw new CliError(`Nothing to undo: no ledger at ${name}`);
  }

  const plan = (ledger: LedgerView) => {
    const entries = [...ledger.entries.values()];
    const complete = entries.filter(
      ({ ids, uncertain }) => ids.length && !uncertain,
    );
    const summary: UndoSummary = {
      total: entries.length,
      forgotten: 0,
      missing: 0,
      failed: 0,
      withoutId: entries.length - complete.length,
    };
    reportUnknownServer(runtime, ledger, ledgerPath);
    runtime.err(
      `${entries.length} imported to ${printable(runtime.baseUrl)}, ${complete.length} to forget`,
    );
    if (summary.withoutId) {
      runtime.err(
        `${summary.withoutId} without a complete record of their ids stay in the ledger; forget those from the dashboard.`,
      );
    }
    return { entries, summary };
  };
  if (dryRun)
    return plan(readLedger(ledgerPath, ownerOf(runtime, options.account)))
      .summary;

  const ledger = openLedger(ledgerPath, ownerOf(runtime, options.account));
  const unwatch = watchSignals();
  const gone = new Set<string>();
  try {
    const { entries, summary } = plan(ledger);
    const reason = `undo import of ${basename(ledgerPath).replace(/\.imported$/, "")}`;
    const { stopped, fatal } = await runPool(
      entries.filter(({ ids }) => ids.length),
      DEFAULT_CONCURRENCY,
      async ({ key, ids, uncertain }) => {
        let forgotten = 0;
        for (const id of ids) {
          try {
            if ((await api.forget(id, reason)) === "forgotten") forgotten++;
          } catch (error) {
            const itemOnly =
              error instanceof RejectedError ||
              error instanceof UncertainError ||
              !(error instanceof CliError);
            if (!itemOnly) throw error;
            // Forgetting twice is harmless, so the whole entry stays.
            if (!uncertain) summary.failed++;
            runtime.err(
              `failed to forget ${printable(id, 80)}: ${errorText(error)}`,
            );
            return;
          }
        }
        // Counted as withoutId: something else may still be stored.
        if (uncertain) return;
        gone.add(key);
        if (forgotten) summary.forgotten++;
        else summary.missing++;
        if (gone.size % PROGRESS_EVERY === 0) {
          runtime.err(`forgot ${gone.size}/${entries.length}`);
        }
      },
    );
    runtime.err(
      `${summary.forgotten} forgotten, ${summary.missing} already missing, ${summary.failed} failed`,
    );
    // Another account on the same server answers "missing" for every id, and
    // dropping the entries would lose the only record of what to forget.
    if (summary.missing && !summary.forgotten) {
      gone.clear();
      runtime.err(
        summary.failed
          ? `${summary.failed} could not be forgotten, so ${name} was kept. Run the same command again.`
          : `The server knows none of these memories, so ${name} was kept. Check that you are signed in to the account that uploaded them; if they are already deleted, delete that file.`,
      );
    }
    if (fatal !== undefined) throw fatal;
    if (stopped !== undefined) throw new CliError(stopped);
    return summary;
  } finally {
    unwatch();
    try {
      ledger.drop(gone);
    } finally {
      ledger.close();
    }
  }
}
