import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { CliError } from "./types";

export const SKILL_NAMES = ["openmemory"] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

export const SKILL_ACTIONS = ["install", "list", "show"] as const;
export type SkillAction = (typeof SKILL_ACTIONS)[number];

type Output = { data: unknown; text: string };

export type SkillInstallStatus = "installed" | "updated" | "unchanged";

export type SkillInstallEntry = {
  name: SkillName;
  path: string;
  status: SkillInstallStatus;
  files: string[];
};

const SKILLS_ROOT = resolve(import.meta.dirname, "../../../skills");

export const defaultSkillsDir = (home: string) =>
  join(home, ".agents", "skills");

export function resolveSkillName(name: string | undefined): SkillName {
  const target = name ?? "openmemory";
  if (!(SKILL_NAMES as readonly string[]).includes(target))
    throw new CliError(
      `Unknown skill "${target}". Available: ${SKILL_NAMES.join(", ")}.`,
      2,
    );
  return target as SkillName;
}

export function readBundledSkill(name: SkillName): string {
  const sourcePath = join(SKILLS_ROOT, name, "SKILL.md");
  if (!existsSync(sourcePath))
    throw new CliError(
      `Bundled skill "${name}" was not found at ${sourcePath}.`,
    );
  return readFileSync(sourcePath, "utf8");
}

function collectSkillFiles(root: string, current = root): string[] {
  const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(current, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSkillFiles(root, fullPath));
    } else if (entry.isFile()) {
      files.push(relative(root, fullPath).split("\\").join("/"));
    }
  }
  return files.sort();
}

function parseDescription(markdown: string): string {
  const block = /^---\n([\s\S]+?)\n---\n/.exec(markdown)?.[1] ?? "";
  for (const line of block.split("\n")) {
    const match = /^description:\s*(.+)$/.exec(line);
    if (match) return match[1].trim();
  }
  return "";
}

/** Runs `openmemory skill list`: lists bundled skills and their descriptions. */
export function listSkills(): Output {
  const skills = SKILL_NAMES.map((name) => ({
    name,
    description: parseDescription(readBundledSkill(name)),
  }));
  return {
    data: { skills },
    text: skills
      .map((skill) => `${skill.name}: ${skill.description}`)
      .join("\n"),
  };
}

/** Runs `openmemory skill show`: prints a bundled SKILL.md. */
export function showSkill(name: string | undefined): Output {
  const resolved = resolveSkillName(name);
  const content = readBundledSkill(resolved);
  return {
    data: { name: resolved, content },
    text: content.trimEnd(),
  };
}

/** Runs `openmemory skill [install]`: copies the skill directory (including references/) into `<dir>/<name>/`. */
export function installSkills(options: {
  name?: string;
  dir: string;
  dryRun?: boolean;
}): Output {
  const name = resolveSkillName(options.name);
  const sourceDir = join(SKILLS_ROOT, name);
  if (!existsSync(join(sourceDir, "SKILL.md")))
    throw new CliError(
      `Bundled skill "${name}" was not found at ${join(sourceDir, "SKILL.md")}.`,
    );

  const dryRun = Boolean(options.dryRun);
  const targetDir = join(options.dir, name);
  const files = collectSkillFiles(sourceDir);

  let installedCount = 0;
  let unchangedCount = 0;

  for (const relPath of files) {
    const content = readFileSync(join(sourceDir, relPath), "utf8");
    const targetPath = join(targetDir, relPath);
    const existing = existsSync(targetPath)
      ? readFileSync(targetPath, "utf8")
      : undefined;
    const fileStatus: SkillInstallStatus =
      existing === undefined
        ? "installed"
        : existing === content
          ? "unchanged"
          : "updated";
    if (fileStatus === "installed") installedCount += 1;
    else if (fileStatus === "unchanged") unchangedCount += 1;

    if (!dryRun && fileStatus !== "unchanged") {
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, content, "utf8");
    }
  }

  const status: SkillInstallStatus =
    unchangedCount === files.length
      ? "unchanged"
      : installedCount === files.length
        ? "installed"
        : "updated";

  const entry: SkillInstallEntry = {
    name,
    path: targetDir,
    status,
    files,
  };

  const text = dryRun
    ? status === "unchanged"
      ? `Dry run: ${name} is already up to date at ${targetDir} (${files.length} files).`
      : `Dry run: would ${status === "installed" ? "install" : "update"} ${name} at ${targetDir} (${files.length} files).`
    : status === "unchanged"
      ? `${name} is already up to date at ${targetDir} (${files.length} files).`
      : `${status === "installed" ? "Installed" : "Updated"} ${name} skill at ${targetDir} (${files.length} files).`;

  return {
    data: { dir: options.dir, dryRun, skills: [entry] },
    text,
  };
}
