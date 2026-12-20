import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface ReactDoctorRatchetConfig {
  description?: string;
  maxErrorCount: number;
  minScore: number;
}

export interface ReactDoctorSummary {
  affectedFileCount?: number;
  errorCount: number;
  score: number;
  scoreLabel?: string;
  totalDiagnosticCount?: number;
  warningCount?: number;
}

export interface ReactDoctorReport {
  error?: string | null;
  ok?: boolean;
  summary?: ReactDoctorSummary;
}

export interface ReactDoctorEvaluation {
  errors: string[];
  ok: boolean;
}

const RAM_TMP_PREFIX = `${path.sep}tmp`;

export function resolveSafeTempDir(
  envTmpDir: string | undefined,
  home: string = homedir(),
): string {
  const trimmed = envTmpDir?.trim();
  if (
    trimmed &&
    trimmed !== RAM_TMP_PREFIX &&
    !trimmed.startsWith(`${RAM_TMP_PREFIX}${path.sep}`)
  ) {
    return trimmed;
  }
  return path.join(home, ".cache", "openmemory", "tmp");
}

export function evaluateReactDoctorReport(
  report: ReactDoctorReport,
  config: ReactDoctorRatchetConfig,
): ReactDoctorEvaluation {
  const errors: string[] = [];

  if (report.ok === false) {
    errors.push(
      `React Doctor reported ok=false${report.error ? `: ${report.error}` : "."}`,
    );
  }

  const summary = report.summary;
  if (
    !summary ||
    typeof summary.score !== "number" ||
    typeof summary.errorCount !== "number"
  ) {
    errors.push(
      "React Doctor JSON output is missing numeric summary.score or summary.errorCount.",
    );
    return { errors, ok: false };
  }

  if (summary.score < config.minScore) {
    errors.push(
      `React Doctor score ${summary.score} is below minimum floor ${config.minScore} (config/react-doctor-ratchet.json).`,
    );
  }

  if (summary.errorCount > config.maxErrorCount) {
    errors.push(
      `React Doctor errorCount ${summary.errorCount} exceeds maximum ceiling ${config.maxErrorCount} (config/react-doctor-ratchet.json).`,
    );
  }

  return { errors, ok: errors.length === 0 };
}

function loadRatchetConfig(root: string): ReactDoctorRatchetConfig {
  const configPath = path.join(root, "config", "react-doctor-ratchet.json");
  const parsed = JSON.parse(
    readFileSync(configPath, "utf8"),
  ) as Partial<ReactDoctorRatchetConfig>;
  if (
    typeof parsed.minScore !== "number" ||
    typeof parsed.maxErrorCount !== "number"
  ) {
    throw new TypeError(
      "config/react-doctor-ratchet.json must specify numeric minScore and maxErrorCount.",
    );
  }
  return {
    description: parsed.description,
    maxErrorCount: parsed.maxErrorCount,
    minScore: parsed.minScore,
  };
}

function runReactDoctorGate() {
  const root = process.cwd();
  const config = loadRatchetConfig(root);
  const tempDir = resolveSafeTempDir(process.env.TMPDIR);
  mkdirSync(tempDir, { recursive: true });
  const outFile = path.join(tempDir, "react-doctor-ci.json");
  rmSync(outFile, { force: true });

  const run = spawnSync(
    "bunx",
    ["react-doctor@latest", ".", "--json", "--json-out", outFile],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        TMPDIR: tempDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  if (run.error) {
    console.error(`Failed to launch react-doctor: ${run.error.message}`);
    process.exit(1);
  }

  if (!existsSync(outFile)) {
    console.error(
      `React Doctor did not write JSON report to ${outFile} (exit=${run.status}).`,
    );
    if (run.stderr.trim()) {
      console.error(run.stderr.trim());
    }
    if (run.stdout.trim()) {
      console.error(run.stdout.trim());
    }
    process.exit(1);
  }

  const report = JSON.parse(readFileSync(outFile, "utf8")) as ReactDoctorReport;
  const evaluation = evaluateReactDoctorReport(report, config);

  if (!evaluation.ok) {
    console.error("React Doctor gate failed:");
    for (const error of evaluation.errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  const summary = report.summary!;
  console.log(
    `React Doctor gate passed: score=${summary.score} (min ${config.minScore}), errors=${summary.errorCount} (max ${config.maxErrorCount}), warnings=${summary.warningCount ?? 0}.`,
  );
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`React Doctor gate self-test failed: ${message}`);
  }
}

function runSelfTest() {
  const fallback = resolveSafeTempDir(undefined, "/home/tester");
  assert(
    fallback === "/home/tester/.cache/openmemory/tmp",
    "falls back to ~/.cache/openmemory/tmp when TMPDIR unset",
  );

  const avoidedRamTmp = resolveSafeTempDir(
    `${path.sep}tmp${path.sep}sub`,
    "/home/tester",
  );
  assert(
    avoidedRamTmp === "/home/tester/.cache/openmemory/tmp",
    "avoids system RAM temp dir",
  );

  const customTmp = resolveSafeTempDir(
    "/home/tester/.cache/custom",
    "/home/tester",
  );
  assert(
    customTmp === "/home/tester/.cache/custom",
    "preserves explicit SSD TMPDIR",
  );

  const passResult = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 2, score: 49, warningCount: 43 } },
    { maxErrorCount: 2, minScore: 45 },
  );
  assert(passResult.ok, "passes when score >= minScore and errors <= ceiling");

  const lowScore = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 0, score: 44 } },
    { maxErrorCount: 2, minScore: 45 },
  );
  assert(!lowScore.ok, "fails when score < minScore");

  const highErrors = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 3, score: 80 } },
    { maxErrorCount: 2, minScore: 45 },
  );
  assert(!highErrors.ok, "fails when errorCount > maxErrorCount");

  console.log("React Doctor gate self-test passed.");
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
  } else {
    runReactDoctorGate();
  }
}
