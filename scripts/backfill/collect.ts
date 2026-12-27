#!/usr/bin/env bun
/**
 * Collect local history into small, reviewable digests for an OpenMemory backfill.
 *
 *   bun scripts/backfill/collect.ts [--out ~/.cache/openmemory-backfill/digests] [--github <user>]
 *
 * A thin wrapper: the sources and their formats live in packages/cli/src/backfill.
 *
 * Nothing leaves the machine. Extraction and import are separate steps (see skills/openmemory/references/backfill.md).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { collect } from "../../packages/cli/src/backfill/index";
import { CliError } from "../../packages/cli/src/types";

export {
  DEFAULT_THEMES,
  groupThreads,
  humanThreads,
  normalizeCwd,
  redact,
  type Theme,
  type ThreadRow,
} from "../../packages/cli/src/backfill/index";

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const out =
    flag("--out") ?? join(homedir(), ".cache/openmemory-backfill/digests");
  try {
    await collect({
      out,
      githubUser: flag("--github"),
      log: (line) => console.log(line),
    });
    console.log(`digests in ${out}`);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    console.error(error.message);
    process.exitCode = error.exitCode;
  }
}
