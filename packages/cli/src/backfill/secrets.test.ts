import { describe, expect, test } from "bun:test";
import { ORDINARY, SECRETS } from "./fixtures";
import {
  hasSecret,
  REMOVED,
  redactEmails,
  removeSecretLines,
  safeText,
  truncate,
} from "./secrets";

describe("secret detection", () => {
  test.each(Object.entries(SECRETS))("catches %s", (_name, text) => {
    expect(hasSecret(text)).toBe(true);
    expect(hasSecret(`Please use ${text} for this`)).toBe(true);
    expect(safeText(text)).toBeUndefined();
  });

  test.each(ORDINARY)("keeps ordinary text: %s", (text) => {
    expect(safeText(text)).toBe(text);
  });

  test("sees through terminal codes and invisible characters", () => {
    const token = "ghp" + "_" + "a1".repeat(18);
    const escape = String.fromCharCode(27);
    expect(hasSecret(`${escape}[31m${token}`)).toBe(true);
    expect(hasSecret(token.replace("_", "_\u200B"))).toBe(true);
    expect(hasSecret(token.replace("p_", "p\u200D_"))).toBe(true);
  });

  test("replaces email addresses but not SSH remotes", () => {
    expect(redactEmails("mail jo.doe+x@mail.example.co.uk now")).toBe(
      "mail [email] now",
    );
    expect(redactEmails("jo%40example.com")).toBe("[email]");
    expect(redactEmails("git@github.com:o/r and bun@1.4.4")).toBe(
      "git@github.com:o/r and bun@1.4.4",
    );
  });
});

test("catches random keys in every common alphabet", () => {
  let missed = 0;
  // A fixed generator, so a failure repeats.
  let seed = 7;
  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed >> 8;
  };
  const alphanumeric =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (const symbols of ["-_", "+/", ""])
    for (let round = 0; round < 500; round++) {
      const alphabet = alphanumeric + symbols;
      const key = Array.from(
        { length: 43 },
        () => alphabet[next() % alphabet.length],
      ).join("");
      if (!hasSecret(`Use this for the deploy: ${key} and rerun it`)) missed++;
    }
  expect(missed).toBeLessThanOrEqual(3);
});

test("stays fast on long repetitive text", () => {
  const started = performance.now();
  for (const unit of [
    "A_",
    "key=",
    "| sudo ",
    "redis-cli ",
    "password ",
    "ab/",
  ])
    hasSecret(unit.repeat(100_000 / unit.length));
  // Quadratic matching took several seconds for one of these.
  expect(performance.now() - started).toBeLessThan(2_000);
});

describe("removing secret lines", () => {
  test("drops the affected line and counts it", () => {
    const text = ["# Rules", "DEPLOY" + "_TOKEN=abc", "Use small PRs"];
    expect(removeSecretLines(text.join("\n"))).toEqual({
      text: `# Rules\n${REMOVED}\nUse small PRs`,
      removed: 1,
    });
  });

  test.each([
    ["a PEM block", SECRETS["PEM block"]!],
    ["an unfinished PEM block", SECRETS["cut PEM block"]!],
    ["a value on the next line", "pass" + "word:\n  hunter2horse"],
    ["a value in a code fence", "**API key**:\n\n```\nqwertyuiop\n```"],
    ["a YAML block", "secret: |\n  first line here\n  hunter2horse of mine"],
  ])("drops all of %s", (_name, block) => {
    const result = removeSecretLines(`before\n${block}`);
    expect(result?.text).toStartWith(`before\n${REMOVED}`);
    expect(result?.text).not.toMatch(/hunter2horse|qwertyuiop|MIIE/);
    expect(result?.removed).toBeGreaterThan(0);
  });

  test("a match that hides the next one does not save it", () => {
    const result = removeSecretLines("pass" + "word:\ntoken:\nqwertyuiop\nend");
    expect(result?.text).toBe(`${REMOVED}\nend`);
  });

  test("stays fast on long hostile input", () => {
    const started = performance.now();
    for (const piece of [
      "a",
      "a.",
      "a@",
      "token ",
      "-a",
      "://",
      "https://a",
      "A1a",
      "=",
      "| ",
    ])
      removeSecretLines(piece.repeat(50_000 / piece.length));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

test("truncation marks the cut, respects the bound and keeps characters whole", () => {
  expect(truncate("short", 20)).toBe("short");
  for (let max = 20; max < 24; max++) {
    const cut = truncate("😀".repeat(30), max);
    expect(cut.length).toBeLessThanOrEqual(max);
    expect(cut).toEndWith("[truncated]");
    expect(cut).not.toMatch(/\p{Cs}/u);
  }
});
