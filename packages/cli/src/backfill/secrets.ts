/**
 * Decides what may leave the machine. A false positive costs one memory and a
 * miss leaks a credential, so every rule here errs towards matching.
 */

const QUOTE = "[\\\\\"'`*\\]]{0,4}";
const GAP = "[^\\S\\n]{0,20}";
const ASSIGN = "(?::=|=>|={1,3}|:)";

/** Names that hold a credential. `tokens: 4096` is a count, not a secret. */
const NAME = [
  `(?!tokens${QUOTE}${GAP}[:=]${GAP}\\d{1,9}(?![\\w-]))`,
  "(?:",
  [
    "pass(?:word|wd|phrase|code)s?",
    "pwd",
    "secret(?!ar)s?",
    "token(?!i[sz])s?",
    "(?:api|access|private|signing|encryption|account|master|secret|auth|license)[ _-]?keys?",
    "credentials?",
    "creds",
    "recovery[ _-]codes?",
    "seed[ _-]phrase",
    "mnemonic",
    "(?<![a-z])t?otp(?![a-z])",
    "(?<![a-z])pw(?![a-z])",
  ].join("|"),
  ")",
].join("");
const NAMED = `${NAME}[\\w.-]{0,40}${QUOTE}(?:${GAP}\\([^)\\n]{0,40}\\))?${GAP}${ASSIGN}`;

/** Not preceded by a letter or digit, so `task-…` is not read as `sk-…`. */
const START = "(?<![A-Za-z0-9])";

const PATTERNS: RegExp[] = [
  // Known formats. Lengths are short on purpose: the source may already have cut the text.
  `${START}(?:gh[pousr]|github_pat)_\\w+`,
  `${START}sk-(?:(?:ant|proj|svcacct|admin|or)-|[\\w-]{8,})`,
  `${START}(?:(?:sk|rk|pk)_(?:live|test)|whsec)_\\w+`,
  `${START}(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{4,}`,
  `${START}(?:xox[a-z]|xapp)-[\\w-]+`,
  "hooks\\.slack\\.com/(?:services|workflows)/\\S+",
  "discord(?:app)?\\.com/api/webhooks/\\S+",
  `${START}(?:AIza[\\w-]{6,}|ya29\\.[\\w-]+|GOCSPX-[\\w-]+|1//0[\\w-]{16,})`,
  `${START}npm_[A-Za-z0-9]{12,}`,
  `${START}eyJ[\\w-]{8,}`,
  "-----BEGIN [^\\n-]{1,60}-----[\\s\\S]*?(?:-----END [^\\n-]{1,60}-----|$)",
  `${START}om_[a-z]{2}_[\\w-]+`,
  `${START}(?:glpat-|hf_|xai-|gsk_|r8_|dop_v1_|shp(?:at|ss|ca|pa)_|SG\\.|AGE-SECRET-KEY-|pypi-|lin_api_|ntn_|tskey-|vc[a-z]_|sbp_|dckr_pat_|ATATT)[\\w.-]{10,}`,
  `${START}\\d{8,10}:AA[\\w-]{30,}`,
  `${START}(?:re_[A-Za-z0-9]{6,}_|sq0[a-z]{3}-|gl[a-z]{2,8}-|PMAK-|figd_)[\\w-]{10,}`,
  `${START}(?:dapi|key-)[0-9a-f]{20,}`,
  `${START}[0-9a-f]{32}-us\\d{1,2}(?!\\w)`,
  // STRIPE_KEY=x. Upper case only: "key: value" is ordinary text.
  `(?<![A-Za-z0-9_])[A-Z_][A-Z0-9_]{0,80}_KEY${QUOTE}${GAP}${ASSIGN}${GAP}\\S`,
  "(?<![\\w-])key=(?=\\S{0,80}\\d)\\S{6}",
  // Opaque strings: mixed-case alphanumerics, 64 hex digits, a bare AWS secret key.
  `${START}(?=[A-Za-z]*\\d)(?=[A-Z\\d]*[a-z])(?=[a-z\\d]*[A-Z])[A-Za-z0-9]{32,}`,
  `(?<!sha256:)${START}[0-9a-f]{64}(?![0-9a-z])`,
  "(?<![\\w+=.~-])(?=\\S{0,39}\\d)(?=\\S{0,39}[a-z])(?=\\S{0,39}[A-Z])[A-Za-z0-9+][A-Za-z0-9/+]{39}(?![\\w/+=-])",
  // The start of a known format cut off at the end of the text.
  `${START}(?:sk-|AKIA|ASIA|AIza|eyJ|npm_|hf_|glpat-)[\\w-]{2,}[^\\S\\n]*(?:\\.{3}|…)?\\s*$`,
].map((source) => new RegExp(source, "g"));

const NAMED_PATTERNS: RegExp[] = [
  // FOO_TOKEN=x, "password": "x", **API key**: x, token (prod): x
  `${NAMED}${GAP}\\S`,
  // The value alone on the following line, possibly inside a code fence.
  `${NAMED}[ \\t]*[|>"'\`+-]{0,4}[ \\t]*\\n(?:[ \\t]*\\n)?(?:[ \\t]*\`\`\`\\w*[ \\t]*\\n)?[ \\t"'\`-]*\\S+[ \\t]*(?=\\n|$)`,
  // A YAML block scalar, however many lines it has.
  `${NAMED}[ \\t]*[|>][+-]?[ \\t]*\\n(?:[ \\t]+\\S[^\\n]*(?:\\n|$))+`,
  "(?:_pass|(?<![a-z])pass)\\s{0,5}=\\s{0,5}\\S",
  "(?<![a-z])pass:\\S",
  // --password x, --api-key=x
  `(?<![\\w-])--?[\\w-]{0,40}?${NAME}[\\w-]{0,40}(?:=|[^\\S\\n]{1,20})["']?(?!-)[^\\s"']`,
  // fish `set -x FOO_TOKEN x`, csh `setenv FOO_TOKEN x`
  `(?<![a-z])(?:set[^\\S\\n]+-\\w+|setenv)[^\\S\\n]+\\w*?${NAME}\\w*[^\\S\\n]+\\S`,
  "(?<![a-z])secret[^\\S\\n]+set(?![a-z])[^\\n]{0,200}[^\\S\\n](?:-b|--body)",
  "\\|[^\\S\\n]*(?:\\w+[^\\S\\n]+){0,3}secret[^\\S\\n]+(?:set|put)(?![a-z])",
  "(?<![a-z])(?:mysql\\w*|mariadb|sshpass|docker[^\\S\\n]+login)(?![a-z])[^\\n]{0,200}?[^\\S\\n]-p[^\\S\\n]?\\S",
  "(?<![a-z])curl(?![a-z])[^\\n]{0,300}?[^\\S\\n](?:-u|--user)[\\s=]{0,5}[^\\s:]+:\\S",
  // Prose: "the password is x", "password for prod: x", "token abc123def456"
  "pass(?:word|wd|phrase|code)\\s+(?:is |was )?(?:now |changed |set |reset |updated )to\\s+\\S",
  "(?<![a-z])redis-cli(?![a-z])[^\\n]{0,200}?[^\\S\\n]-a[^\\S\\n]?\\S",
  "\\|[^\\S\\n]*sudo[^\\n]{0,40}[^\\S\\n]-\\w*S",
  "pass(?:word|wd|phrase|code)\\s+(?:is|was|will be)(?![a-z])\\s*:?\\s*\\S",
  `pass(?:word|wd|phrase|code)\\s+(?:for|to|of|on)\\s[^\\n:=]{1,40}[:=]${GAP}\\S`,
  "pass(?:word|wd|phrase|code)\\s+(?:to\\s+|of\\s+)?[\"'`]?(?=\\S*\\d)(?=\\S*[a-z])\\S{6,}",
  "(?:token|secret|key|credential)s?\\s+(?:(?:is|was)\\s*:?\\s*)?[\"'`]?(?=\\S*\\d)(?=\\S*[a-z])[\\w.~+/=-]{12,}",
  "\\|[^|\\n]{0,40}(?:password|passphrase|token|secret|api[ _-]?key)[^|\\n]{0,20}\\|\\s{0,10}[`\"']?(?=[^\\s|]*\\d)[^\\s|]{6,}\\s{0,10}\\|",
  "<[^<>\\n]{0,40}(?:password|passwd|secret|token|api_?key)[^<>\\n]{0,40}>[^<\\s]",
  // HTTP credentials
  `authorization${QUOTE}\\s{0,5}[:=]\\s{0,5}\\S`,
  "(?<![a-z])(?:bearer|basic)\\s+(?:(?=\\S*[\\d=])[\\w.~+/=$-]{6,}|[\\w.~+/=$-]{16,})",
  "(?<![a-z])cookie\\s{0,5}:\\s{0,5}[^\\s=]+=",
  "(?<![a-z])[a-z][a-z0-9+.-]{0,30}://(?:[^\\s/:@]*:[^\\s@]{1,500}|[^\\s/:@]{16,})@",
  "[?&](?:sig|signature|x-amz-signature|x-amz-credential|key|code|auth)=[\\w%.~+/-]{6,}",
].map((source) => new RegExp(source, "gi"));

const RULES = [...PATTERNS, ...NAMED_PATTERNS];
const OPAQUE_TOKEN_RE = /[\w+/-]{32,}/g;
const CRLF_RE = /\r\n?/g;
const INVISIBLE_OR_SURROGATE_RE = /(?![\n\t\u200D])[\p{Cc}\p{Cf}]|\p{Cs}/gu;
const TRAILING_SURROGATE_RE = /\p{Cs}$/u;
const WHITESPACE_RUN_RE = /\s+/g;

/**
 * Single-pass char-class check equivalent to testing `[a-z]`, `[A-Z]`, `\d`
 * and counting `(?<=[a-z])[A-Z\d]|(?<=[A-Z])\d|(?<=\d)[A-Za-z]` transitions.
 */
function isOpaqueToken(token: string): boolean {
  let hasLower = false;
  let hasUpper = false;
  let hasDigit = false;
  let prev = 0; // 0=other, 1=lower, 2=upper, 3=digit
  let changes = 0;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    let kind = 0;
    if (code >= 97 && code <= 122) {
      kind = 1;
      hasLower = true;
    } else if (code >= 65 && code <= 90) {
      kind = 2;
      hasUpper = true;
    } else if (code >= 48 && code <= 57) {
      kind = 3;
      hasDigit = true;
    }
    if (
      (prev === 1 && (kind === 2 || kind === 3)) ||
      (prev === 2 && kind === 3) ||
      (prev === 3 && (kind === 1 || kind === 2))
    ) {
      changes += 1;
    }
    prev = kind;
  }
  return (
    hasLower &&
    hasUpper &&
    hasDigit &&
    changes >= Math.max(6, token.length * 0.15)
  );
}

/**
 * Random strings in the base64 and token alphabets, which `-`, `_`, `/` and `+`
 * split too finely for the rules above. Random text changes between lower case,
 * upper case and digits far more often than paths and branch names do.
 */
function hasOpaqueString(text: string): boolean {
  OPAQUE_TOKEN_RE.lastIndex = 0;
  for (
    let match = OPAQUE_TOKEN_RE.exec(text);
    match;
    match = OPAQUE_TOKEN_RE.exec(text)
  ) {
    if (isOpaqueToken(match[0])) {
      OPAQUE_TOKEN_RE.lastIndex = 0;
      return true;
    }
  }
  OPAQUE_TOKEN_RE.lastIndex = 0;
  return false;
}

function opaqueStringOffsets(text: string): number[] {
  const offsets: number[] = [];
  OPAQUE_TOKEN_RE.lastIndex = 0;
  for (
    let match = OPAQUE_TOKEN_RE.exec(text);
    match;
    match = OPAQUE_TOKEN_RE.exec(text)
  ) {
    if (isOpaqueToken(match[0])) {
      offsets.push(match.index);
    }
  }
  OPAQUE_TOKEN_RE.lastIndex = 0;
  return offsets;
}

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;?]*[ -/]*[@-~]`, "g");

function needsClean(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 10 && code !== 9) || code >= 0x7f) {
      return true;
    }
  }
  return false;
}

/** Drops terminal codes, control and invisible characters, and broken surrogates. */
export function clean(text: string) {
  if (!needsClean(text)) return text;
  return text
    .replace(CRLF_RE, "\n")
    .replace(ANSI, "")
    .replace(INVISIBLE_OR_SURROGATE_RE, "");
}

function stripJoiners(cleaned: string) {
  return cleaned.includes("\u200D") ? cleaned.replaceAll("\u200D", "") : cleaned;
}

function hasSecretClean(cleaned: string) {
  const scanned = stripJoiners(cleaned);
  for (const rule of RULES) {
    if (scanned.search(rule) !== -1) return true;
  }
  return hasOpaqueString(scanned);
}

export function hasSecret(text: string) {
  return hasSecretClean(clean(text));
}

const EMAIL =
  /(?<![\p{L}\d._+%-])(?!git@)[\p{L}\d._+%-]+(?:@|%40)(?:[\p{L}\d-]+\.)+\p{L}{2,}/giu;

/** `git@host:owner/repo` is an SSH remote, not a person. */
export function redactEmails(text: string) {
  if (!text.includes("@") && !text.includes("%")) return text;
  return text.replace(EMAIL, "[email]");
}

/** Text that may be uploaded, or undefined when it may hold a secret. */
export function safeText(text: string) {
  const cleaned = clean(text);
  return hasSecretClean(cleaned) ? undefined : redactEmails(cleaned);
}

export const REMOVED = "[removed by OpenMemory backfill]";

/** First and last line of every match, overlaps merged. */
function secretLines(text: string) {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
    starts.push(at + 1);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const ranges: [number, number][] = [];
  for (const rule of RULES) {
    rule.lastIndex = 0;
    for (let match = rule.exec(text); match; match = rule.exec(text)) {
      ranges.push([
        lineAt(match.index),
        lineAt(match.index + match[0].length - 1),
      ]);
      // Step inside the match: another secret may start there and end later.
      rule.lastIndex = match.index + 1;
    }
    rule.lastIndex = 0;
  }
  for (const index of opaqueStringOffsets(text))
    ranges.push([lineAt(index), lineAt(index)]);
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [from, to] of ranges) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** Replaces each line or block that may hold a secret. Undefined if some would remain. */
export function removeSecretLines(text: string) {
  let lines = clean(text).split("\n");
  let removed = 0;
  // Removing one block can expose another, so repeat until nothing matches.
  for (let pass = 0; pass < 5; pass++) {
    const joined = lines.join("\n");
    const ranges = secretLines(stripJoiners(joined));
    if (!ranges.length) return { text: redactEmails(joined), removed };
    removed += ranges.length;
    const kept: string[] = [];
    let next = 0;
    for (const [from, to] of ranges) {
      kept.push(...lines.slice(next, from), REMOVED);
      next = to + 1;
    }
    lines = [...kept, ...lines.slice(next)];
  }
  return undefined;
}

const TRUNCATED = " [truncated]";

/** Call only on text that already went through `safeText`. */
export function truncate(text: string, max: number) {
  if (text.length <= max) return text;
  return (
    text
      .slice(0, max - TRUNCATED.length)
      .replace(TRAILING_SURROGATE_RE, "")
      .trimEnd() + TRUNCATED
  );
}

export function oneLine(text: string) {
  return text.replace(WHITESPACE_RUN_RE, " ").trim();
}
