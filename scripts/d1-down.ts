/**
 * Applies the latest generated D1 down migration (apps/api/drizzle-down/).
 *
 *   bun run db:down                    # LOCAL D1 only (wrangler d1 execute --local)
 *   bun run db:down -- --dry-run       # print the plan, run nothing
 *   bun run db:down -- --remote        # break-glass: needs OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION=1
 *
 * A down restores schema, not data. Use D1 Time Travel for data.
 * Irreversible migrations (see `<tag>.irreversible.json`) are refused.
 * The remote path runs scripts/check-d1-recovery-point.sh (which reuses
 * scripts/check-d1-recovery-receipt.sh) first and aborts when it fails.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DOWN_DIR_NAME,
  downFileName,
  irreversibleFileName,
  readJournalTags,
  resolveDrizzleDirs,
  type IrreversibleMarker,
} from "./generate-d1-down-migrations";

export const D1_DATABASE = "openmemory-auth";
export const BREAK_GLASS_ENV = "OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION";

export const DATA_NOTICE =
  "A down restores the schema, not the data: rows in dropped tables or columns are gone. Use D1 Time Travel to recover data.";

export interface PlannedCommand {
  cwd: string;
  argv: string[];
  /** Why the command runs, for the dry run output. */
  label: string;
}

export interface DownPlan {
  tag: string;
  remote: boolean;
  commands: PlannedCommand[];
}

export class DownRefusedError extends Error {}

export function planDown(
  repoRoot: string,
  options: { remote?: boolean; env?: Record<string, string | undefined> } = {},
): DownPlan {
  const remote = options.remote === true;
  const env = options.env ?? process.env;
  const { upDir, downDir } = resolveDrizzleDirs(repoRoot);
  const entries = readJournalTags(upDir);
  const latest = entries.at(-1);
  if (!latest)
    throw new DownRefusedError("No migrations in the drizzle journal.");

  const markerPath = path.join(downDir, irreversibleFileName(latest.tag));
  if (existsSync(markerPath)) {
    const marker = JSON.parse(
      readFileSync(markerPath, "utf8"),
    ) as IrreversibleMarker;
    throw new DownRefusedError(
      `Refusing to roll back ${latest.tag}: it is irreversible. ${marker.reason}`,
    );
  }
  const downFile = path.join(downDir, downFileName(latest.tag));
  if (!existsSync(downFile)) {
    throw new DownRefusedError(
      `No down file for ${latest.tag}. Run \`bun run db:generate:down\`.`,
    );
  }
  if (remote && env[BREAK_GLASS_ENV] !== "1") {
    throw new DownRefusedError(
      `Refusing to roll back remote D1 without ${BREAK_GLASS_ENV}=1 (explicit break-glass run, same gate as scripts/apply-d1-migrations-remote.sh).`,
    );
  }

  const apiDir = path.join(repoRoot, "apps", "api");
  const target = remote ? "--remote" : "--local";
  const wrangler = (args: string[]) => [
    "bun",
    "run",
    "wrangler",
    "d1",
    "execute",
    D1_DATABASE,
    target,
    "--config",
    "wrangler.jsonc",
    ...args,
  ];
  const commands: PlannedCommand[] = [];
  if (remote) {
    commands.push({
      cwd: repoRoot,
      argv: ["bash", "scripts/check-d1-recovery-point.sh"],
      label: "verify a D1 Time Travel recovery point (blocks on failure)",
    });
  }
  commands.push({
    cwd: apiDir,
    argv: wrangler(["--file", `${DOWN_DIR_NAME}/${downFileName(latest.tag)}`]),
    label: `apply ${downFileName(latest.tag)}`,
  });
  // Wrangler's own bookkeeping row, so `d1 migrations apply` can re-run the up.
  commands.push({
    cwd: apiDir,
    argv: wrangler([
      "--command",
      `DELETE FROM d1_migrations WHERE name = '${latest.tag}.sql'`,
    ]),
    label: `forget ${latest.tag}.sql in wrangler's d1_migrations table`,
  });
  return { tag: latest.tag, remote, commands };
}

function main(): number {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  let plan: DownPlan;
  try {
    plan = planDown(process.cwd(), { remote: args.has("--remote") });
  } catch (error) {
    if (error instanceof DownRefusedError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }

  console.log(
    `Rolling back ${plan.tag} on ${plan.remote ? "REMOTE" : "local"} D1.`,
  );
  console.log(DATA_NOTICE);
  for (const command of plan.commands) {
    console.log(
      `${dryRun ? "[dry-run] " : ""}${command.label}: ${command.argv.join(" ")}`,
    );
    if (dryRun) continue;
    const result = spawnSync(command.argv[0]!, command.argv.slice(1), {
      cwd: command.cwd,
      stdio: "inherit",
    });
    if (result.status !== 0) {
      console.error(
        `Step failed (exit ${result.status ?? "unknown"}); stopping.`,
      );
      return result.status ?? 1;
    }
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) process.exit(main());
