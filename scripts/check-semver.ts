import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const WORKSPACE_SOURCE_PATTERN = /^(apps|packages)\/([^/]+)\/src\/(.+)$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export type SemverTuple = readonly [number, number, number];

export interface SemverEvaluationInput {
  baseRootVersion: string;
  baseWorkspaceVersions: Record<string, string | null>;
  changedFiles: string[];
  currentRootVersion: string | undefined;
  currentWorkspaceVersions: Record<string, string | undefined>;
}

export interface SemverEvaluationResult {
  errors: string[];
  ok: boolean;
  touchedWorkspaces: string[];
}

export function parseSemver(version: string | undefined): SemverTuple | null {
  if (typeof version !== "string") {
    return null;
  }
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: string, b: string): number {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB) {
    throw new Error(`Invalid SemVer comparison: "${a}" vs "${b}"`);
  }
  for (let i = 0; i < 3; i += 1) {
    const diff = parsedA[i] - parsedB[i];
    if (diff !== 0) {
      return diff > 0 ? 1 : -1;
    }
  }
  return 0;
}

export function isReleaseSourceFile(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  const match = WORKSPACE_SOURCE_PATTERN.exec(normalized);
  if (!match) {
    return null;
  }
  const [, group, pkgName, innerPath] = match;
  if (
    innerPath.endsWith(".md") ||
    innerPath === "routeTree.gen.ts" ||
    innerPath.includes("/__tests__/") ||
    innerPath.startsWith("__tests__/") ||
    TEST_FILE_PATTERN.test(innerPath)
  ) {
    return null;
  }
  return `${group}/${pkgName}`;
}

export function evaluateSemverCheck(
  input: SemverEvaluationInput,
): SemverEvaluationResult {
  const errors: string[] = [];

  const parsedCurrentRoot = parseSemver(input.currentRootVersion);
  if (!parsedCurrentRoot) {
    errors.push(
      `Root package.json must declare a valid SemVer version (major.minor.patch), found: ${JSON.stringify(input.currentRootVersion)}`,
    );
  }

  for (const [workspaceDir, version] of Object.entries(
    input.currentWorkspaceVersions,
  )) {
    if (!parseSemver(version)) {
      errors.push(
        `${workspaceDir}/package.json must declare a valid SemVer version (major.minor.patch), found: ${JSON.stringify(version)}`,
      );
    }
  }

  const parsedBaseRoot = parseSemver(input.baseRootVersion);
  if (!parsedBaseRoot) {
    errors.push(
      `Base root package.json has invalid SemVer version: ${JSON.stringify(input.baseRootVersion)}`,
    );
  }

  const rootBumped =
    parsedCurrentRoot !== null &&
    parsedBaseRoot !== null &&
    compareSemver(input.currentRootVersion!, input.baseRootVersion) > 0;

  if (
    parsedCurrentRoot !== null &&
    parsedBaseRoot !== null &&
    compareSemver(input.currentRootVersion!, input.baseRootVersion) < 0
  ) {
    errors.push(
      `Root package.json version decreased (${input.baseRootVersion} -> ${input.currentRootVersion}).`,
    );
  }

  for (const [workspaceDir, currentVersion] of Object.entries(
    input.currentWorkspaceVersions,
  )) {
    const baseVersion = input.baseWorkspaceVersions[workspaceDir];
    if (
      baseVersion &&
      parseSemver(baseVersion) &&
      currentVersion &&
      parseSemver(currentVersion) &&
      compareSemver(currentVersion, baseVersion) < 0
    ) {
      errors.push(
        `${workspaceDir}/package.json version decreased (${baseVersion} -> ${currentVersion}).`,
      );
    }
  }

  const touchedSet = new Set<string>();
  for (const filePath of input.changedFiles) {
    const workspaceDir = isReleaseSourceFile(filePath);
    if (workspaceDir) {
      touchedSet.add(workspaceDir);
    }
  }
  const touchedWorkspaces = [...touchedSet].sort();

  for (const workspaceDir of touchedWorkspaces) {
    const currentVersion = input.currentWorkspaceVersions[workspaceDir];
    const baseVersion = input.baseWorkspaceVersions[workspaceDir];
    const workspaceBumped =
      currentVersion !== undefined &&
      parseSemver(currentVersion) !== null &&
      (baseVersion === null ||
        baseVersion === undefined ||
        (parseSemver(baseVersion) !== null &&
          compareSemver(currentVersion, baseVersion) > 0));

    if (!workspaceBumped && !rootBumped) {
      errors.push(
        `Source files under ${workspaceDir}/src changed without a SemVer bump in ${workspaceDir}/package.json (${baseVersion ?? "none"} -> ${currentVersion ?? "missing"}) or root package.json (${input.baseRootVersion} -> ${input.currentRootVersion ?? "missing"}).`,
      );
    }
  }

  return {
    errors,
    ok: errors.length === 0,
    touchedWorkspaces,
  };
}

function readPackageVersion(filePath: string): string | undefined {
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
    version?: unknown;
  };
  return typeof parsed.version === "string" ? parsed.version : undefined;
}

function readBasePackageVersion(
  root: string,
  baseRef: string,
  relativePath: string,
): string | null {
  try {
    const content = execFileSync(
      "git",
      ["show", `${baseRef}:${relativePath}`],
      {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const parsed = JSON.parse(content) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

function discoverWorkspaces(root: string): string[] {
  const workspaces: string[] = [];
  for (const group of ["apps", "packages"]) {
    const groupDir = path.join(root, group);
    if (!existsSync(groupDir)) {
      continue;
    }
    for (const entry of readdirSync(groupDir)) {
      const pkgJson = path.join(groupDir, entry, "package.json");
      if (existsSync(pkgJson)) {
        workspaces.push(`${group}/${entry}`);
      }
    }
  }
  return workspaces.sort();
}

function resolveBaseRef(argv: string[]): string {
  const baseFlagIndex = argv.indexOf("--base");
  if (baseFlagIndex !== -1 && argv[baseFlagIndex + 1]) {
    return argv[baseFlagIndex + 1];
  }
  const envBase = process.env.OPENMEMORY_SEMVER_BASE_REF?.trim();
  if (envBase) {
    return envBase;
  }
  const githubBase = process.env.GITHUB_BASE_REF?.trim();
  if (githubBase) {
    return `origin/${githubBase}`;
  }
  return "origin/main";
}

function gitRefExists(root: string, ref: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function resolveMergeBase(root: string, baseRef: string): string | null {
  try {
    const sha = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha.length > 0 ? sha : null;
  } catch {
    return null;
  }
}

function runSemverCheck() {
  const root = process.cwd();
  const workspaces = discoverWorkspaces(root);
  const currentRootVersion = readPackageVersion(
    path.join(root, "package.json"),
  );
  const currentWorkspaceVersions: Record<string, string | undefined> = {};
  for (const workspaceDir of workspaces) {
    currentWorkspaceVersions[workspaceDir] = readPackageVersion(
      path.join(root, workspaceDir, "package.json"),
    );
  }

  const baseRef = resolveBaseRef(process.argv.slice(2));
  const enforceDiff = process.env.OPENMEMORY_ENFORCE_SEMVER === "1";
  const mergeBase = gitRefExists(root, baseRef)
    ? resolveMergeBase(root, baseRef)
    : null;

  if (!mergeBase) {
    const manifestOnly = evaluateSemverCheck({
      baseRootVersion: "0.0.0",
      baseWorkspaceVersions: {},
      changedFiles: [],
      currentRootVersion,
      currentWorkspaceVersions,
    });
    if (!manifestOnly.ok) {
      for (const error of manifestOnly.errors) {
        console.error(error);
      }
      process.exit(1);
    }
    if (enforceDiff) {
      console.error(
        `SemVer check failed: unable to resolve merge-base against "${baseRef}" in git history.`,
      );
      process.exit(1);
    }
    console.log(
      `SemVer manifest check passed (merge-base for "${baseRef}" unavailable locally; skipped diff check).`,
    );
    return;
  }

  // Diff against working tree locally (matching disk package.json reads) and
  // against HEAD in CI enforcement mode.
  const diffArgs = enforceDiff
    ? ["diff", "--name-only", mergeBase, "HEAD"]
    : ["diff", "--name-only", mergeBase];
  const diffOutput = execFileSync("git", diffArgs, {
    cwd: root,
    encoding: "utf8",
  });
  const changedFiles = diffOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const baseRootVersion =
    readBasePackageVersion(root, mergeBase, "package.json") ?? "0.0.0";
  const baseWorkspaceVersions: Record<string, string | null> = {};
  for (const workspaceDir of workspaces) {
    baseWorkspaceVersions[workspaceDir] = readBasePackageVersion(
      root,
      mergeBase,
      `${workspaceDir}/package.json`,
    );
  }

  const result = evaluateSemverCheck({
    baseRootVersion,
    baseWorkspaceVersions,
    changedFiles,
    currentRootVersion,
    currentWorkspaceVersions,
  });

  if (!result.ok) {
    console.error(
      `SemVer check failed against ${baseRef} (merge-base ${mergeBase.slice(0, 8)}):`,
    );
    for (const error of result.errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  console.log(
    `SemVer check passed against ${baseRef} (merge-base ${mergeBase.slice(0, 8)}, root=${currentRootVersion}, touched source workspaces=${result.touchedWorkspaces.length}).`,
  );
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`SemVer self-test failed: ${message}`);
  }
}

function runSelfTest() {
  assert(parseSemver("0.1.0") !== null, "accepts valid 0.1.0");
  assert(parseSemver("12.34.56") !== null, "accepts multi-digit versions");
  assert(parseSemver("01.0.0") === null, "rejects leading zeros");
  assert(parseSemver("1.0") === null, "rejects 2-part versions");
  assert(parseSemver("v1.0.0") === null, "rejects leading v");
  assert(compareSemver("0.1.1", "0.1.0") === 1, "patch bump increases");
  assert(compareSemver("0.2.0", "0.1.9") === 1, "minor bump beats patch");
  assert(compareSemver("0.10.0", "0.9.0") === 1, "numeric minor comparison");
  assert(compareSemver("1.0.0", "0.99.99") === 1, "major bump beats minor");
  assert(compareSemver("0.1.0", "0.1.0") === 0, "equal versions compare 0");
  assert(compareSemver("0.1.0", "0.1.1") === -1, "downgrade compares -1");

  assert(
    isReleaseSourceFile("apps/api/src/utils.ts") === "apps/api",
    "detects api source change",
  );
  assert(
    isReleaseSourceFile("packages/core/src/index.ts") === "packages/core",
    "detects package source change",
  );
  assert(
    isReleaseSourceFile("apps/web/src/connection-defaults.test.ts") === null,
    "ignores unit test files under src",
  );
  assert(
    isReleaseSourceFile("apps/web/src/routeTree.gen.ts") === null,
    "ignores generated routeTree",
  );
  assert(
    isReleaseSourceFile("apps/web/e2e/dashboard.spec.ts") === null,
    "ignores e2e specs",
  );
  assert(
    isReleaseSourceFile("scripts/check-semver.ts") === null,
    "ignores root scripts",
  );

  const docsOnly = evaluateSemverCheck({
    baseRootVersion: "0.1.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: ["README.md", "apps/api/test/auth.test.ts"],
    currentRootVersion: "0.1.0",
    currentWorkspaceVersions: { "apps/api": "0.1.0" },
  });
  assert(docsOnly.ok, "allows test/doc-only changes without bump");

  const missingBump = evaluateSemverCheck({
    baseRootVersion: "0.1.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: ["apps/api/src/utils.ts"],
    currentRootVersion: "0.1.0",
    currentWorkspaceVersions: { "apps/api": "0.1.0" },
  });
  assert(!missingBump.ok, "fails when source changes without any bump");

  const workspaceBump = evaluateSemverCheck({
    baseRootVersion: "0.1.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: ["apps/api/src/utils.ts"],
    currentRootVersion: "0.1.0",
    currentWorkspaceVersions: { "apps/api": "0.1.1" },
  });
  assert(workspaceBump.ok, "passes when touched workspace package bumps");

  const rootBump = evaluateSemverCheck({
    baseRootVersion: "0.1.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: ["apps/api/src/utils.ts"],
    currentRootVersion: "0.2.0",
    currentWorkspaceVersions: { "apps/api": "0.1.0" },
  });
  assert(rootBump.ok, "passes when root package.json bumps");

  const downgrade = evaluateSemverCheck({
    baseRootVersion: "0.2.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: ["README.md"],
    currentRootVersion: "0.1.9",
    currentWorkspaceVersions: { "apps/api": "0.1.0" },
  });
  assert(!downgrade.ok, "rejects version downgrade");

  const invalidManifest = evaluateSemverCheck({
    baseRootVersion: "0.1.0",
    baseWorkspaceVersions: { "apps/api": "0.1.0" },
    changedFiles: [],
    currentRootVersion: "0.1.0",
    currentWorkspaceVersions: { "apps/api": "not-semver" },
  });
  assert(!invalidManifest.ok, "rejects invalid workspace semver");

  console.log("SemVer check self-test passed.");
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
  } else {
    runSemverCheck();
  }
}
