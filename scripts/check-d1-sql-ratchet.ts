import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Raw D1 SQL is banned in apps/api/src: every query goes through drizzle.
 * The only way to keep a raw site is a named, justified entry here (file ->
 * exact site count plus a one-line reason for why drizzle cannot express it).
 */
export interface D1RawSqlException {
  count: number;
  reason: string;
}

export interface D1RatchetConfig {
  description?: string;
  exceptions: Record<string, D1RawSqlException>;
}

export interface D1RatchetResult {
  counts: Record<string, number>;
  total: number;
  violations: string[];
}

export const EXCLUDED_API_SRC_FILES = new Set([
  "apps/api/src/memory-graph.ts",
  "apps/api/src/db/schema.ts",
]);

export const REMOTE_WRANGLER_D1_ALLOWLIST = new Set([
  "scripts/apply-d1-migrations-remote.sh",
  // Break-glass remote rollback: refuses without OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION=1
  // and runs scripts/check-d1-recovery-point.sh first.
  "scripts/d1-down.ts",
  ".github/workflows/live-smoke.yml",
]);

const REMOTE_WRANGLER_D1_PATTERN = new RegExp(
  "wrangler(?:\\s+\\S+)*\\s+d1\\s+(?:--remote\\s+(?:migrations\\s+apply|execute)|(?:migrations\\s+apply|execute)[^\\n]*--remote)",
  "g",
);

const D1_PREPARE_PATTERN =
  /(?<!\bresolveGrantClaims)(?:\?\.|\.)\s*prepare\s*\(/g;
const D1_DIRECT_METHOD_PATTERN =
  /\b(?:AUTH_DB|SEND_BUDGET_DB)(?:\?\.|\.)\s*(?:exec|batch|raw)\s*\(/g;
const DRIZZLE_RAW_SQL_PATTERN =
  /(?:\?\.|\.)\s*(?:run|all|get|values)\s*\(\s*sql\b/g;

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function isRegexPreceder(prevToken: string): boolean {
  if (!prevToken) return true;
  if (
    [
      "=",
      "(",
      "[",
      "{",
      ",",
      ";",
      ":",
      "!",
      "&",
      "|",
      "?",
      "+",
      "-",
      "*",
      "%",
      "^",
      "~",
      "<",
      ">",
    ].includes(prevToken)
  ) {
    return true;
  }
  return [
    "return",
    "case",
    "throw",
    "typeof",
    "void",
    "delete",
    "in",
    "of",
    "instanceof",
    "new",
    "yield",
    "await",
  ].includes(prevToken);
}

/**
 * Strips JS/TS comments, regex literals, and string/template text while
 * preserving code tokens and `${...}` template expressions so SQL text inside
 * strings/comments cannot trigger false positives.
 */
export function stripCommentsAndLiterals(source: string): string {
  let out = "";
  let i = 0;
  let lastToken = "";

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    // Single-line comment
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length) {
        if (source[i] === "*" && source[i + 1] === "/") {
          out += "  ";
          i += 2;
          break;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }

    // Regex literal
    if (ch === "/" && isRegexPreceder(lastToken)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < source.length && source[j] !== "\n") {
        const rc = source[j]!;
        if (rc === "\\") {
          j += 2;
          continue;
        }
        if (rc === "[") inClass = true;
        else if (rc === "]") inClass = false;
        else if (rc === "/" && !inClass) {
          j++;
          while (j < source.length && /[a-z]/i.test(source[j]!)) j++;
          closed = true;
          break;
        }
        j++;
      }
      if (closed) {
        out += " ".repeat(j - i);
        i = j;
        lastToken = "regex";
        continue;
      }
    }

    // Single or double-quoted string (cannot cross unescaped newline)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i++;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < source.length) {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (c === "\n") {
          out += "\n";
          i++;
          break;
        }
        if (c === quote) {
          out += quote;
          i++;
          break;
        }
        out += " ";
        i++;
      }
      lastToken = "string";
      continue;
    }

    // Template literal (preserve `${...}` expressions, blank raw chunks)
    if (ch === "`") {
      out += "`";
      i++;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\" && i + 1 < source.length) {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (c === "`") {
          out += "`";
          i++;
          break;
        }
        if (c === "$" && source[i + 1] === "{") {
          out += "${";
          i += 2;
          let depth = 1;
          const exprStart = i;
          while (i < source.length && depth > 0) {
            const ec = source[i]!;
            if (ec === "{") depth++;
            else if (ec === "}") depth--;
            if (depth > 0) i++;
          }
          out += stripCommentsAndLiterals(source.slice(exprStart, i));
          if (i < source.length && source[i] === "}") {
            out += "}";
            i++;
          }
          continue;
        }
        out += c === "\n" ? "\n" : " ";
        i++;
      }
      lastToken = "template";
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) i++;
      const word = source.slice(start, i);
      out += word;
      lastToken = word;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) {
      lastToken = ch;
    }
    i++;
  }

  return out;
}

export function countRawD1SqlSites(source: string): number {
  const cleaned = stripCommentsAndLiterals(source);
  const prepareMatches = cleaned.match(D1_PREPARE_PATTERN)?.length ?? 0;
  const directMatches = cleaned.match(D1_DIRECT_METHOD_PATTERN)?.length ?? 0;
  const drizzleRawMatches = cleaned.match(DRIZZLE_RAW_SQL_PATTERN)?.length ?? 0;
  return prepareMatches + directMatches + drizzleRawMatches;
}

function collectFilesRecursive(
  dir: string,
  predicate: (relPath: string) => boolean,
  rootDir: string,
): string[] {
  if (!existsSync(dir)) return [];
  const collected: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      collected.push(...collectFilesRecursive(fullPath, predicate, rootDir));
    } else if (stat.isFile()) {
      const rel = toPosixPath(path.relative(rootDir, fullPath));
      if (predicate(rel)) {
        collected.push(rel);
      }
    }
  }
  return collected.sort();
}

export function checkRemoteWranglerD1Usage(
  repoRoot: string,
  allowlist: ReadonlySet<string> = REMOTE_WRANGLER_D1_ALLOWLIST,
): string[] {
  const candidates = new Set<string>();

  const rootPkg = path.join(repoRoot, "package.json");
  if (existsSync(rootPkg)) candidates.add("package.json");

  const appsDir = path.join(repoRoot, "apps");
  if (existsSync(appsDir)) {
    for (const entry of readdirSync(appsDir)) {
      const pkgPath = path.join(appsDir, entry, "package.json");
      if (existsSync(pkgPath)) {
        candidates.add(`apps/${entry}/package.json`);
      }
    }
  }

  for (const rel of collectFilesRecursive(
    path.join(repoRoot, "scripts"),
    () => true,
    repoRoot,
  )) {
    candidates.add(rel);
  }

  for (const rel of collectFilesRecursive(
    path.join(repoRoot, ".github", "workflows"),
    () => true,
    repoRoot,
  )) {
    candidates.add(rel);
  }

  const violations: string[] = [];
  for (const rel of [...candidates].sort()) {
    if (allowlist.has(rel)) continue;
    const content = readFileSync(path.join(repoRoot, rel), "utf8").replace(
      /\\\r?\n/g,
      " ",
    );
    const matches = content.match(REMOTE_WRANGLER_D1_PATTERN);
    if (matches && matches.length > 0) {
      violations.push(
        `Disallowed remote Wrangler D1 command in ${rel} (${matches[0].trim()}). Route remote D1 migrations through scripts/apply-d1-migrations-remote.sh.`,
      );
    }
  }
  return violations;
}

export function checkD1SqlRatchet(options?: {
  repoRoot?: string;
  configPath?: string;
  remoteAllowlist?: ReadonlySet<string>;
}): D1RatchetResult {
  const repoRoot = options?.repoRoot ?? process.cwd();
  const configPath =
    options?.configPath ??
    path.join(repoRoot, "config", "d1-raw-sql-ratchet.json");

  if (!existsSync(configPath)) {
    throw new Error(`Missing D1 raw SQL ratchet config: ${configPath}`);
  }

  const config = JSON.parse(
    readFileSync(configPath, "utf8"),
  ) as D1RatchetConfig;
  const exceptions = config.exceptions ?? {};

  const apiSrcDir = path.join(repoRoot, "apps", "api", "src");
  const sourceFiles = collectFilesRecursive(
    apiSrcDir,
    (rel) => rel.endsWith(".ts") && !EXCLUDED_API_SRC_FILES.has(rel),
    repoRoot,
  );

  const counts: Record<string, number> = {};
  const violations: string[] = [];
  let total = 0;

  for (const rel of sourceFiles) {
    const content = readFileSync(path.join(repoRoot, rel), "utf8");
    const count = countRawD1SqlSites(content);
    if (count > 0) {
      counts[rel] = count;
      total += count;
    }

    const exception = Object.prototype.hasOwnProperty.call(exceptions, rel)
      ? exceptions[rel]
      : undefined;
    const allowed = exception?.count ?? 0;

    if (count > allowed) {
      violations.push(
        exception
          ? `${rel} has ${count} raw D1 SQL site(s) but only ${allowed} are allowed by its documented exception. Use typed Drizzle queries instead of raw D1 SQL.`
          : `${rel} contains ${count} raw D1 SQL site(s). Raw SQL is banned for the D1 auth database: use typed Drizzle queries, or add a justified entry to "exceptions" in config/d1-raw-sql-ratchet.json.`,
      );
    } else if (exception && count < allowed) {
      violations.push(
        `${rel} has ${count} raw D1 SQL site(s), fewer than its documented exception (${allowed}). Tighten the exception in config/d1-raw-sql-ratchet.json${count === 0 ? " (remove the entry)" : ""}.`,
      );
    }
  }

  // Exceptions must be explicit and justified, and may not outlive their code.
  const scannedSet = new Set(sourceFiles);
  for (const [rel, exception] of Object.entries(exceptions)) {
    if (!scannedSet.has(rel)) {
      violations.push(
        `Stale raw SQL exception ${rel} does not match any scanned file under apps/api/src. Remove it from config/d1-raw-sql-ratchet.json.`,
      );
    } else if (!Number.isInteger(exception?.count) || exception.count <= 0) {
      violations.push(
        `Invalid raw SQL exception count for ${rel}: ${String(exception?.count)} (must be a positive integer).`,
      );
    }
    if (typeof exception?.reason !== "string" || !exception.reason.trim()) {
      violations.push(
        `Raw SQL exception ${rel} needs a one-line "reason" explaining why drizzle cannot express it.`,
      );
    }
  }

  violations.push(
    ...checkRemoteWranglerD1Usage(
      repoRoot,
      options?.remoteAllowlist ?? REMOTE_WRANGLER_D1_ALLOWLIST,
    ),
  );

  return { counts, total, violations };
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  try {
    const result = checkD1SqlRatchet();
    if (result.violations.length > 0) {
      console.error(
        `D1 raw SQL check failed:\n- ${result.violations.join("\n- ")}`,
      );
      process.exit(1);
    }
    console.log(
      `D1 raw SQL check passed (${result.total} documented exception site(s) across ${Object.keys(result.counts).length} file(s); zero disallowed remote Wrangler D1 commands).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
