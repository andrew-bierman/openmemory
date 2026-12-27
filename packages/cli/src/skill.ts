import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CliError } from "./types";

export const SKILL_NAMES = ["openmemory", "openmemory-backfill"] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

export const SKILL_ACTIONS = ["install", "list", "show"] as const;
export type SkillAction = (typeof SKILL_ACTIONS)[number];

type Output = { data: unknown; text: string };

export type SkillInstallStatus = "installed" | "updated" | "unchanged";

export type SkillInstallEntry = {
  name: SkillName;
  path: string;
  status: SkillInstallStatus;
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

/** Runs `openmemory skill [install]`: writes SKILL.md into `<dir>/<name>/SKILL.md`. */
export function installSkills(options: {
  name?: string;
  all?: boolean;
  dir: string;
  dryRun?: boolean;
}): Output {
  const names: readonly SkillName[] = options.all
    ? SKILL_NAMES
    : [resolveSkillName(options.name)];
  const dryRun = Boolean(options.dryRun);
  const entries: SkillInstallEntry[] = names.map((name) => {
    const content = readBundledSkill(name);
    const targetPath = join(options.dir, name, "SKILL.md");
    const existing = existsSync(targetPath)
      ? readFileSync(targetPath, "utf8")
      : undefined;
    const status: SkillInstallStatus =
      existing === undefined
        ? "installed"
        : existing === content
          ? "unchanged"
          : "updated";
    if (!dryRun && status !== "unchanged") {
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, content, "utf8");
    }
    return { name, path: targetPath, status };
  });

  const text = entries
    .map((entry) => {
      if (dryRun) {
        return entry.status === "unchanged"
          ? `Dry run: ${entry.name} is already up to date at ${entry.path}.`
          : `Dry run: would ${entry.status === "installed" ? "install" : "update"} ${entry.name} at ${entry.path}.`;
      }
      if (entry.status === "unchanged")
        return `${entry.name} is already up to date at ${entry.path}.`;
      return `${entry.status === "installed" ? "Installed" : "Updated"} ${entry.name} skill at ${entry.path}.`;
    })
    .join("\n");

  return {
    data: { dir: options.dir, dryRun, skills: entries },
    text,
  };
}
