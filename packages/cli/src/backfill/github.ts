import { CliError } from "../types";
import { oneLine, safeText, truncate } from "./secrets";
import {
  type Candidate,
  type CommandRunner,
  compare,
  dayOf,
  groupBy,
  isRecord,
  type Log,
  metadataFor,
  type SourcePlan,
  tagsFor,
} from "./shared";

type GitHubRepo = {
  name: string;
  description: string;
  language: string;
  createdAt: string;
  pushedAt: string;
  isFork: boolean;
  isArchived: boolean;
  isPrivate: boolean;
  topics: string[];
};
type GitHubPr = { repo: string; title: string; closedAt: string };

const PR_LIMIT = 1000;

/**
 * Letters, digits and single inner hyphens, 39 at most. Enterprise-managed
 * accounts add an underscore and a short code.
 */
const LOGIN =
  /^(?=.{1,39}$)[a-z\d](?:[a-z\d]|-(?=[a-z\d]))*(?:_[a-z\d]{3,8})?$/i;
const REPO_NAME_RE = /^[\w.-]{1,100}$/;
const REPO_WITH_OWNER_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;

/** The login to read, or undefined when gh can't say who is signed in. */
export function githubLogin(run: CommandRunner, requested?: string) {
  if (requested !== undefined) {
    if (!LOGIN.test(requested))
      throw new CliError(
        `Not a GitHub username: ${JSON.stringify(requested)}`,
        2,
      );
    return requested;
  }
  const login = run(["gh", "api", "user", "--jq", ".login"])?.trim();
  return login && LOGIN.test(login) ? login : undefined;
}

function parseRepo(value: unknown): GitHubRepo | undefined {
  if (!isRecord(value) || typeof value.name !== "string") return;
  if (!REPO_NAME_RE.test(value.name)) return;
  if (!dayOf(value.createdAt)) return;
  const language = isRecord(value.primaryLanguage)
    ? value.primaryLanguage.name
    : undefined;
  const topics = Array.isArray(value.repositoryTopics)
    ? value.repositoryTopics
    : [];
  return {
    name: value.name,
    description: typeof value.description === "string" ? value.description : "",
    language: typeof language === "string" ? language : "",
    createdAt: value.createdAt as string,
    // Null for a repository nobody has pushed to.
    pushedAt: (dayOf(value.pushedAt)
      ? value.pushedAt
      : value.createdAt) as string,
    isFork: value.isFork === true,
    isArchived: value.isArchived === true,
    isPrivate: value.isPrivate === true,
    topics: topics.flatMap((topic) =>
      isRecord(topic) && typeof topic.name === "string" ? [topic.name] : [],
    ),
  };
}

function parsePr(value: unknown): GitHubPr | undefined {
  if (!isRecord(value) || !isRecord(value.repository)) return;
  const repo = value.repository.nameWithOwner;
  if (typeof repo !== "string" || !REPO_WITH_OWNER_RE.test(repo)) return;
  if (typeof value.title !== "string" || !dayOf(value.closedAt)) return;
  return { repo, title: value.title, closedAt: value.closedAt as string };
}

/** Undefined when gh failed or printed something other than a JSON list. */
function readList<T>(
  raw: string | undefined,
  parse: (value: unknown) => T | undefined,
  what: string,
  log: Log,
) {
  let values: unknown;
  try {
    values = JSON.parse(raw ?? "");
  } catch {
    return;
  }
  if (!Array.isArray(values)) return;
  const parsed = values.map(parse).filter((value) => value !== undefined);
  if (parsed.length < values.length)
    log(
      `github: skipped ${values.length - parsed.length} malformed ${what} rows`,
    );
  return parsed;
}

function readRepos(run: CommandRunner, user: string, log: Log) {
  const raw = run([
    "gh",
    "repo",
    "list",
    user,
    "--limit",
    "1000",
    "--json",
    "name,description,primaryLanguage,createdAt,pushedAt,isFork,isArchived,isPrivate,repositoryTopics",
  ]);
  return readList(raw, parseRepo, "repository", log)
    ?.filter((repo) => !repo.isFork)
    .sort((a, b) => compare(b.pushedAt, a.pushedAt) || compare(a.name, b.name));
}

function readPrs(run: CommandRunner, user: string, log: Log, since?: string) {
  const raw = run([
    "gh",
    "search",
    "prs",
    "--author",
    user,
    "--merged",
    ...(since ? ["--merged-at", `>=${since}`] : []),
    "--limit",
    String(PR_LIMIT),
    "--json",
    "repository,title,closedAt",
  ]);
  const prs = readList(raw, parsePr, "pull request", log);
  if (prs && prs.length >= PR_LIMIT)
    log(
      `github: GitHub search returns at most ${PR_LIMIT} pull requests, so some are missing`,
    );
  return prs?.sort(
    (a, b) =>
      compare(b.closedAt, a.closedAt) ||
      compare(a.repo, b.repo) ||
      compare(a.title, b.title),
  );
}

export function collectGitHub(
  run: CommandRunner,
  requested: string | undefined,
  log: Log,
  write: (name: string, text: string) => void,
) {
  const unavailable = "skip github: gh unavailable or not logged in";
  const user = githubLogin(run, requested);
  if (!user) return log(unavailable);
  const list = readRepos(run, user, log);
  if (!list) return log(unavailable);
  write(
    "github-repos.txt",
    list
      .map((r) =>
        [
          r.name,
          `created ${r.createdAt.slice(0, 10)}`,
          `pushed ${r.pushedAt.slice(0, 10)}`,
          r.language,
          `${r.isArchived ? "archived " : ""}${r.isPrivate ? "private" : "public"}`,
          r.topics.join(" "),
          r.description.slice(0, 200),
        ].join(" | "),
      )
      .join("\n") + "\n",
  );
  const prs = readPrs(run, user, log) ?? [];
  const byRepo = groupBy(prs, (pr) => pr.repo);
  const sections = [...byRepo]
    .sort((a, b) => b[1].length - a[1].length)
    .map(
      ([repo, merged]) =>
        `## ${repo} (${merged.length} merged PRs)\n${merged
          .slice(0, 40)
          .map(
            (pr) => `- ${pr.closedAt.slice(0, 10)} ${pr.title.slice(0, 110)}`,
          )
          .join("\n")}`,
    );
  write("github-prs.txt", sections.join("\n") + "\n");
  log(`github: ${list.length} repos, ${prs.length} merged PRs`);
}

function repoMemory(user: string, repo: GitHubRepo): Candidate | undefined {
  const description = safeText(repo.description);
  if (description === undefined) return;
  const topics = safeText(repo.topics.join(", "));
  if (topics === undefined) return;
  const language = safeText(repo.language);
  if (language === undefined) return;
  const created = repo.createdAt.slice(0, 10);
  const kind = [
    repo.isArchived ? "archived" : "",
    repo.isPrivate ? "private" : "public",
    truncate(oneLine(language), 40),
  ];
  // No last-push date: it would change this text on every push.
  const content = [
    `The user (GitHub ${user}) has the ${kind.filter(Boolean).join(" ")} GitHub repository ${user}/${repo.name}, created ${created}.`,
    description.trim() && `Description: ${truncate(oneLine(description), 500)}`,
    topics && `Topics: ${truncate(oneLine(topics), 300)}`,
  ];
  return {
    date: repo.pushedAt,
    item: {
      kind: "memory",
      type: "fact",
      identity: `repository ${user}/${repo.name}`,
      content: content.filter(Boolean).join("\n"),
      tags: tagsFor("github", repo.name),
      metadata: metadataFor("github", created, {
        repo: `${user}/${repo.name}`,
      }),
    },
  };
}

const MAX_CONTENT = 1800;

/** Covers one finished month, so later merges never change it. */
function monthMemory(
  user: string,
  prs: GitHubPr[],
  titles: string[],
): Candidate {
  // Newest first, as readPrs sorted them.
  const { repo, closedAt } = prs[0]!;
  const month = closedAt.slice(0, 7);
  const header = `In ${month}, the user (GitHub ${user}) merged ${prs.length} pull request${prs.length === 1 ? "" : "s"} in ${repo}. Titles, newest first:`;
  const lines = [header];
  let totalLength = header.length;
  let listed = 0;
  for (const title of titles) {
    if (totalLength + title.length + 1 > MAX_CONTENT) break;
    lines.push(title);
    totalLength += title.length + 1;
    listed++;
  }
  if (listed < prs.length) {
    lines.push(`[truncated: ${prs.length - listed} more not listed]`);
  }
  const content = lines.join("\n");
  return {
    date: closedAt,
    item: {
      kind: "memory",
      type: "episode",
      identity: `pull requests ${repo} ${month}`,
      content,
      tags: tagsFor("github", repo.split("/")[1]!),
      metadata: metadataFor("github", closedAt.slice(0, 10), { repo, month }),
    },
  };
}

export function planGitHub(
  run: CommandRunner,
  requested: string | undefined,
  log: Log,
  now: number,
  since?: string,
): SourcePlan {
  const user = githubLogin(run, requested);
  const repos = user ? readRepos(run, user, log) : undefined;
  if (!user || !repos)
    return {
      candidates: [],
      redacted: 0,
      unavailable: "gh is missing or not logged in",
    };
  let redacted = 0;
  const candidates: Candidate[] = [];
  for (const repo of repos) {
    const candidate = repoMemory(user, repo);
    if (candidate) candidates.push(candidate);
    else redacted++;
  }
  // Whole months only: a month cut by `since` could never be completed later.
  const from = since && `${since.slice(0, 7)}-01`;
  const thisMonth = new Date(now).toISOString().slice(0, 7);
  const prs = readPrs(run, user, log, from);
  // gh already filtered; this covers a gh that ignores the qualifier.
  const wanted = (prs ?? []).filter(
    (pr) =>
      (!from || pr.closedAt.slice(0, 10) >= from) &&
      pr.closedAt.slice(0, 7) < thisMonth,
  );
  const months = groupBy(
    wanted,
    (pr) => `${pr.repo} ${pr.closedAt.slice(0, 7)}`,
  );
  for (const group of months.values()) {
    const titles: string[] = [];
    for (const { title, closedAt } of group) {
      const safe = safeText(title);
      if (safe === undefined) redacted++;
      else
        titles.push(
          `- ${closedAt.slice(0, 10)} ${truncate(oneLine(safe), 110)}`,
        );
    }
    if (titles.length) candidates.push(monthMemory(user, group, titles));
  }
  return {
    candidates,
    redacted,
    unavailable: prs
      ? undefined
      : "the pull request search failed, so only repositories were read",
  };
}
