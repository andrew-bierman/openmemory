import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CliError, loginCommand, type Runtime } from "../types";

export type Credentials = {
  baseUrl: string;
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  scope?: string;
};

const FILE_NAME = "credentials.json";
const LOCK_WAIT_MS = 60_000;

export function credentialsPath(runtime: Runtime) {
  return join(runtime.configDir, FILE_NAME);
}

function errorCode(error: unknown) {
  return String((error as { code?: unknown }).code ?? "unknown error");
}

function isCredentials(value: unknown): value is Credentials {
  const candidate = value as Partial<Credentials> | null;
  return (
    candidate !== null &&
    typeof candidate === "object" &&
    typeof candidate.baseUrl === "string" &&
    typeof candidate.clientId === "string" &&
    typeof candidate.accessToken === "string" &&
    typeof candidate.expiresAt === "number" &&
    Number.isFinite(candidate.expiresAt) &&
    ["string", "undefined"].includes(typeof candidate.refreshToken) &&
    ["string", "undefined"].includes(typeof candidate.scope)
  );
}

/** Undefined when nobody signed in. Throws when the file is there but unusable. */
export function readCredentials(runtime: Runtime): Credentials | undefined {
  const path = credentialsPath(runtime);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw new CliError(`Could not read ${path} (${errorCode(error)}).`);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (isCredentials(value)) return value;
  } catch {
    // Reported below, without the parser's message: it can quote the file.
  }
  throw new CliError(
    `${path} is damaged. Run ${loginCommand(runtime.baseUrl)} to replace it.`,
  );
}

/** Replaces the file in one step, so readers see the old or the new one whole. */
export function writeCredentials(runtime: Runtime, credentials: Credentials) {
  const path = credentialsPath(runtime);
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(runtime.configDir, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify(credentials, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new CliError(`Could not save ${path} (${errorCode(error)}).`);
  }
}

/** Also clears temporary files a killed process left, since they hold tokens. */
export function removeCredentials(runtime: Runtime) {
  const path = credentialsPath(runtime);
  try {
    const names = readdirSync(runtime.configDir);
    for (const name of names)
      if (name.startsWith(`${FILE_NAME}.`) && name.endsWith(".tmp"))
        rmSync(join(runtime.configDir, name), { force: true });
    if (!names.includes(FILE_NAME)) return false;
    rmSync(path, { force: true });
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw new CliError(`Could not remove ${path} (${errorCode(error)}).`);
  }
}

/**
 * Lets one process at a time change the credentials. The lock is SQLite's on an
 * empty database, which the system drops when its holder dies, so there is no
 * stale lock to detect. Returns the release function, or undefined if another
 * process kept the lock for a minute. Keep the function until the work is done:
 * the lock also goes when it is garbage collected. Where locking is impossible, such as a
 * read-only directory, callers carry on without it.
 */
export async function acquireLock(
  runtime: Runtime,
): Promise<(() => void) | undefined> {
  let database: Database;
  try {
    mkdirSync(runtime.configDir, { recursive: true, mode: 0o700 });
    database = new Database(join(runtime.configDir, "credentials.lock"));
  } catch {
    return () => {};
  }
  const deadline = runtime.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      database.run("BEGIN EXCLUSIVE");
      return () => {
        database.run("ROLLBACK");
        database.close();
      };
    } catch (error) {
      const busy = errorCode(error).startsWith("SQLITE_BUSY");
      if (!busy || runtime.now() >= deadline) {
        database.close();
        return busy ? undefined : () => {};
      }
    }
    await runtime.sleep(100);
  }
}
