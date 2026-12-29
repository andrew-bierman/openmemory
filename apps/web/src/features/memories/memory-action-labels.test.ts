import { describe, expect, test } from "vitest";
import {
  MEMORY_LABEL_SNIPPET_LIMIT,
  memoryActionLabel,
  memoryLabelSnippet,
} from "./memory-action-labels";

describe("memoryLabelSnippet", () => {
  test("keeps short content as one line", () => {
    expect(memoryLabelSnippet("Uses bun and TypeScript")).toBe(
      "Uses bun and TypeScript",
    );
  });

  test("collapses whitespace so the label stays on one line", () => {
    expect(memoryLabelSnippet("Uses bun\n\tand   TypeScript")).toBe(
      "Uses bun and TypeScript",
    );
  });

  test("cuts long content and marks the cut", () => {
    const snippet = memoryLabelSnippet("x".repeat(200));
    expect(snippet.length).toBe(MEMORY_LABEL_SNIPPET_LIMIT + 1);
    expect(snippet.endsWith("…")).toBe(true);
  });

  test("does not cut a word in half with a trailing space", () => {
    const snippet = memoryLabelSnippet(`${"x".repeat(47)} tail`);
    expect(snippet).toBe(`${"x".repeat(47)}…`);
  });

  test("blank content is empty", () => {
    expect(memoryLabelSnippet("   \n  ")).toBe("");
  });
});

describe("memoryActionLabel", () => {
  test("names the action and the memory it acts on", () => {
    expect(memoryActionLabel("Inspect", "Uses bun")).toBe(
      "Inspect memory: Uses bun",
    );
    expect(memoryActionLabel("Forget", "Uses bun")).toBe(
      "Forget memory: Uses bun",
    );
  });

  test("keeps the visible action word first", () => {
    expect(memoryActionLabel("Inspect", "Uses bun")).toContain("Inspect");
    expect(memoryActionLabel("Forget", "Uses bun")).toContain("Forget");
  });

  test("names the action even when the memory has no content", () => {
    expect(memoryActionLabel("Forget", "")).toBe("Forget memory");
  });

  test("never leaks newlines into the label", () => {
    expect(memoryActionLabel("Inspect", "a\nb")).not.toContain("\n");
  });
});

describe("memoryLabelSnippet limit guards and Reinforce action", () => {
  test("falls back to default limit for non-positive or non-finite limits", () => {
    const longText = "a".repeat(60);
    const expected = `${"a".repeat(48)}…`;
    expect(memoryLabelSnippet(longText, 0)).toBe(expected);
    expect(memoryLabelSnippet(longText, -5)).toBe(expected);
    expect(memoryLabelSnippet(longText, Number.NaN)).toBe(expected);
    expect(memoryLabelSnippet(longText, Number.POSITIVE_INFINITY)).toBe(expected);
  });

  test("floors fractional positive limits", () => {
    expect(memoryLabelSnippet("hello world", 5.9)).toBe("hello…");
  });

  test("formats Reinforce action labels", () => {
    expect(memoryActionLabel("Reinforce", "  Important   fact  ")).toBe(
      "Reinforce memory: Important fact",
    );
  });
});
