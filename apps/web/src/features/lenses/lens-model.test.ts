import { describe, expect, test } from "vitest";
import {
  BLANK_LENS,
  draftToInput,
  holdsEverything,
  lensIdFromName,
  rankTags,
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
