import { describe, expect, test } from "vitest";
import {
  BLANK_LENS,
  draftToInput,
  filterTagSuggestions,
  holdsEverything,
  lensIdFromName,
  mergeUniqueTags,
  rankTags,
  summarizeLensRules,
} from "./lens-model";

describe("lensIdFromName", () => {
  test.each([
    ["Coding", "coding"],
    ["  My  Work! ", "my-work"],
    ["Café crème", "cafe-creme"],
    ["🚀 Launch", "launch"],
    ["2026", "2026"],
    ["", ""],
    ["   ", ""],
  ])("turns %p into %p", (name, id) => {
    expect(lensIdFromName(name)).toBe(id);
  });

  test("gives a name without Latin letters its own valid id", () => {
    const rocket = lensIdFromName("🚀");
    expect(rocket).toMatch(/^lens-[a-z0-9]+$/);
    expect(lensIdFromName("🚀")).toBe(rocket);
    expect(lensIdFromName("🌱")).not.toBe(rocket);
    expect(lensIdFromName("仕事")).toMatch(/^lens-[a-z0-9-]+$/);
  });

  test("keeps the id of a very long name valid", () => {
    expect(lensIdFromName("a".repeat(120))).toBe("a".repeat(64));
    expect(lensIdFromName(`${"a".repeat(63)} b`)).toBe("a".repeat(63));
    expect(lensIdFromName("仕".repeat(120)).length).toBeLessThanOrEqual(64);
  });
});

describe("holdsEverything", () => {
  test("only a lens without any rule holds everything", () => {
    expect(holdsEverything(BLANK_LENS)).toBe(true);
    expect(holdsEverything({ ...BLANK_LENS, includeTags: ["a"] })).toBe(false);
    expect(holdsEverything({ ...BLANK_LENS, excludeTags: ["a"] })).toBe(false);
    expect(holdsEverything({ ...BLANK_LENS, types: ["fact"] })).toBe(false);
    expect(holdsEverything({ ...BLANK_LENS, match: "assigned" })).toBe(false);
  });
});

test("an emptied name and description are left out", () => {
  expect(draftToInput({ ...BLANK_LENS, name: " Work " })).toMatchObject({
    description: undefined,
    name: "Work",
  });
});

describe("rankTags", () => {
  const memories = [
    { tags: ["Home", "code"] },
    { tags: ["home"] },
    { tags: ["zoo"] },
  ];

  test("orders by use, then name, and joins spellings", () => {
    expect(rankTags(memories)).toEqual(["Home", "code", "zoo"]);
  });

  test("puts tags that fit a starter first", () => {
    expect(rankTags(memories, ["code"])).toEqual(["code", "Home", "zoo"]);
  });
});

describe("filterTagSuggestions", () => {
  const suggestions = ["Work", "code", "Coding", "home", "Ops", "notes"];

  test("excludes selected tags case-insensitively and applies limit", () => {
    expect(filterTagSuggestions(suggestions, ["CODE", "home"], "", 3)).toEqual([
      "Work",
      "Coding",
      "Ops",
    ]);
  });

  test("filters by trimmed case-insensitive draft substring", () => {
    expect(filterTagSuggestions(suggestions, ["code"], "  CO ", 8)).toEqual([
      "Coding",
    ]);
  });

  test("returns empty for non-positive limit or empty suggestions", () => {
    expect(filterTagSuggestions(suggestions, [], "", 0)).toEqual([]);
    expect(filterTagSuggestions([], [], "co", 8)).toEqual([]);
  });
});

describe("mergeUniqueTags", () => {
  test("appends only new tags case-insensitively while preserving order", () => {
    expect(
      mergeUniqueTags(["Code", "home"], ["code", "Ops", "HOME", "ops", "ui"]),
    ).toEqual(["Code", "home", "Ops", "ui"]);
  });

  test("returns copy with unchanged contents when all incoming tags exist", () => {
    const current = ["alpha", "beta"];
    const merged = mergeUniqueTags(current, ["ALPHA", "beta"]);
    expect(merged).toEqual(["alpha", "beta"]);
  });
});

describe("summarizeLensRules", () => {
  test("summarizes rule-based lenses concisely", () => {
    expect(summarizeLensRules(BLANK_LENS)).toBe("All memories");
    expect(
      summarizeLensRules({
        ...BLANK_LENS,
        includeTags: ["code"],
        excludeTags: ["old", "draft"],
        types: ["fact"],
        consolidated: true,
      }),
    ).toBe("1 include tag · 2 exclude tags · 1 type · consolidated");
  });

  test("summarizes assigned lenses with optional consolidated flag", () => {
    expect(summarizeLensRules({ ...BLANK_LENS, match: "assigned" })).toBe(
      "Hand-picked",
    );
    expect(
      summarizeLensRules({
        ...BLANK_LENS,
        consolidated: true,
        match: "assigned",
      }),
    ).toBe("Hand-picked · consolidated");
  });
});
