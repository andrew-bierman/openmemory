import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface ReactDoctorRatchetConfig {
  description?: string;
  maxErrorCount: number;
  maxWarningCount?: number;
  minScore: number;
}

export interface ReactDoctorSummary {
  affectedFileCount?: number;
  errorCount: number;
  score: number | null;
  scoreLabel?: string | null;
  totalDiagnosticCount?: number;
  warningCount?: number;
}

export interface ReactDoctorReportError {
  chain?: string[];
  message?: string;
  name?: string;
}

export interface ReactDoctorReport {
  error?: string | ReactDoctorReportError | null;
  ok?: boolean;
  summary?: ReactDoctorSummary;
}

export interface ReactDoctorEvaluation {
  errors: string[];
  ok: boolean;
  warnings: string[];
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

function formatReportError(
  error: string | ReactDoctorReportError | null | undefined,
): string {
  if (!error) {
    return "";
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error.message === "string" && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return JSON.stringify(error);
}

export function evaluateReactDoctorReport(
  report: ReactDoctorReport,
  config: ReactDoctorRatchetConfig,
): ReactDoctorEvaluation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (report.ok === false) {
    const detail = formatReportError(report.error);
    errors.push(
      `React Doctor reported ok=false${detail ? `: ${detail}` : "."}`,
    );
  }

  const summary = report.summary;
  if (!summary || typeof summary.errorCount !== "number") {
    errors.push(
      "React Doctor JSON output is missing numeric summary.errorCount.",
    );
    return { errors, ok: false, warnings };
  }

  if (typeof summary.score === "number") {
    if (summary.score < config.minScore) {
      errors.push(
        `React Doctor score ${summary.score} is below minimum floor ${config.minScore} (config/react-doctor-ratchet.json).`,
      );
    }
  } else {
    warnings.push(
      "React Doctor remote score was unavailable (summary.score is null); enforcing local errorCount/warningCount ceilings only.",
    );
  }

  if (summary.errorCount > config.maxErrorCount) {
    errors.push(
      `React Doctor errorCount ${summary.errorCount} exceeds maximum ceiling ${config.maxErrorCount} (config/react-doctor-ratchet.json).`,
    );
  }

  if (
    typeof config.maxWarningCount === "number" &&
    typeof summary.warningCount === "number" &&
    summary.warningCount > config.maxWarningCount
  ) {
    errors.push(
      `React Doctor warningCount ${summary.warningCount} exceeds maximum ceiling ${config.maxWarningCount} (config/react-doctor-ratchet.json).`,
    );
  }

  return { errors, ok: errors.length === 0, warnings };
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
    maxWarningCount:
      typeof parsed.maxWarningCount === "number"
        ? parsed.maxWarningCount
        : undefined,
    minScore: parsed.minScore,
  };
}

function runReactDoctorGate() {
  const root = process.cwd();
  const config = loadRatchetConfig(root);
  const tempDir = resolveSafeTempDir(process.env.TMPDIR);
  mkdirSync(tempDir, { recursive: true });
  const outFile = path.join(
    tempDir,
    `react-doctor-${process.pid}-${randomUUID()}.json`,
  );

  try {
    const run = spawnSync(
      "bunx",
      [
        "--no-install",
        "react-doctor",
        ".",
        "-y",
        "--no-supply-chain",
        "--json",
        "--json-out",
        outFile,
      ],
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

    let report: ReactDoctorReport;
    try {
      report = JSON.parse(readFileSync(outFile, "utf8")) as ReactDoctorReport;
    } catch (error) {
      console.error(
        `Failed to parse React Doctor JSON report: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (run.stderr.trim()) {
        console.error(run.stderr.trim());
      }
      process.exit(1);
    }

    const evaluation = evaluateReactDoctorReport(report, config);
    for (const warning of evaluation.warnings) {
      console.warn(`Warning: ${warning}`);
    }

    if (!evaluation.ok) {
      console.error("React Doctor gate failed:");
      for (const error of evaluation.errors) {
        console.error(`- ${error}`);
      }
      process.exit(1);
    }

    const summary = report.summary!;
    const scoreDisplay =
      typeof summary.score === "number" ? String(summary.score) : "unavailable";
    const warningCeiling =
      typeof config.maxWarningCount === "number"
        ? ` (max ${config.maxWarningCount})`
        : "";
    console.log(
      `React Doctor gate passed: score=${scoreDisplay} (min ${config.minScore}), errors=${summary.errorCount} (max ${config.maxErrorCount}), warnings=${summary.warningCount ?? 0}${warningCeiling}.`,
    );
  } finally {
    rmSync(outFile, { force: true });
  }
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
    { maxErrorCount: 2, maxWarningCount: 45, minScore: 45 },
  );
  assert(passResult.ok, "passes when score >= minScore and errors <= ceiling");

  const offlinePass = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 2, score: null, warningCount: 43 } },
    { maxErrorCount: 2, maxWarningCount: 45, minScore: 45 },
  );
  assert(
    offlinePass.ok && offlinePass.warnings.length === 1,
    "degrades gracefully when remote score is null while enforcing error/warning ceilings",
  );

  const lowScore = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 0, score: 44, warningCount: 10 } },
    { maxErrorCount: 2, maxWarningCount: 45, minScore: 45 },
  );
  assert(!lowScore.ok, "fails when score < minScore");

  const highErrors = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 3, score: 80, warningCount: 10 } },
    { maxErrorCount: 2, maxWarningCount: 45, minScore: 45 },
  );
  assert(!highErrors.ok, "fails when errorCount > maxErrorCount");

  const highWarnings = evaluateReactDoctorReport(
    { ok: true, summary: { errorCount: 0, score: 80, warningCount: 46 } },
    { maxErrorCount: 2, maxWarningCount: 45, minScore: 45 },
  );
  assert(!highWarnings.ok, "fails when warningCount > maxWarningCount");

  const objectError = evaluateReactDoctorReport(
    {
      error: { message: "Oxlint failed", name: "Error" },
      ok: false,
      summary: { errorCount: 0, score: null },
    },
    { maxErrorCount: 2, minScore: 45 },
  );
  assert(
    !objectError.ok &&
      objectError.errors.some((line) => line.includes("Oxlint failed")),
    "formats structured object report.error message cleanly",
  );

  console.log("React Doctor gate self-test passed.");
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
  } else {
    runReactDoctorGate();
  }
}
