import type { Memory } from "@openmemory/client";
import { describe, expect, test } from "bun:test";
import {
  buildUpdateInput,
  draftFromMemory,
  isEditDirty,
  isMemoryEditable,
  normalizeTags,
  validateEditContent,
  validateEditImportance,
  validateEditTags,
} from "./memory-edit-model";

const now = new Date("2026-12-20T12:00:00.000Z");

function memory(overrides: Partial<Memory> = {}): Memory {
  return {
    content: "Ship on Fridays",
    createdAt: "2026-12-01T00:00:00.000Z",
    entityIds: [],
    id: "mem_1",
    importance: 0.5,
    isLatest: true,
    status: "active",
    tags: ["release", "team"],
    type: "fact",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("draft", () => {
  test("shows the memory as text", () => {
    expect(draftFromMemory(memory())).toEqual({
      content: "Ship on Fridays",
      importance: "0.5",
      tags: "release, team",
    });
    expect(draftFromMemory(memory({ importance: undefined })).importance).toBe(
      "",
    );
  });

  test("tags are trimmed, deduplicated and never empty", () => {
    expect(normalizeTags(" a, b ,a,, ")).toEqual(["a", "b"]);
    expect(normalizeTags("")).toEqual([]);
  });

  test("only the current version is editable", () => {
    expect(isMemoryEditable(memory())).toBe(true);
    for (const status of ["superseded", "forgotten", "archived"]) {
      expect(isMemoryEditable(memory({ status }))).toBe(false);
    }
  });
});

describe("isEditDirty", () => {
  const original = memory();
  const draft = draftFromMemory(original);

  test("is false until something changes", () => {
    expect(isEditDirty(original, draft)).toBe(false);
    expect(isEditDirty(original, { ...draft, tags: "team,release" })).toBe(
      false,
    );
    expect(isEditDirty(original, { ...draft, importance: "0.50" })).toBe(false);
    expect(isEditDirty(original, { ...draft, importance: "" })).toBe(false);
  });

  test("sees each field", () => {
    expect(isEditDirty(original, { ...draft, content: "Ship daily" })).toBe(
      true,
    );
    expect(isEditDirty(original, { ...draft, tags: "release" })).toBe(true);
    expect(isEditDirty(original, { ...draft, tags: "" })).toBe(true);
    expect(isEditDirty(original, { ...draft, importance: "0" })).toBe(true);
  });

  test("an untouched tag that holds a comma is not an edit", () => {
    const odd = memory({ tags: ["a,b"] });
    expect(isEditDirty(odd, draftFromMemory(odd))).toBe(false);
  });
});

describe("validation", () => {
  test("content must not be blank", () => {
    expect(validateEditContent("  \n")).toBe("Write something to remember.");
    expect(typeof validateEditContent("x".repeat(200_001))).toBe("string");
    expect(validateEditContent("fine")).toBeUndefined();
  });

  test("tags are bounded", () => {
    expect(validateEditTags("a, b")).toBeUndefined();
    const bounds = "Use up to 50 comma-separated tags, 80 characters each.";
    expect(validateEditTags("x".repeat(80))).toBeUndefined();
    expect(validateEditTags("x".repeat(81))).toBe(bounds);
    const tags = Array.from({ length: 51 }, (_, index) => `t${index}`);
    expect(validateEditTags(tags.slice(0, 50).join(","))).toBeUndefined();
    expect(validateEditTags(tags.join(","))).toBe(bounds);
    // A repeated tag is sent once, so it does not count twice.
    const repeated = [...tags.slice(0, 50), "t0"].join(",");
    expect(validateEditTags(repeated)).toBeUndefined();
  });

  test("importance is a number from 0 to 1, or left alone", () => {
    for (const value of ["", "0", "0.75", "1"]) {
      expect(validateEditImportance(value)).toBeUndefined();
    }
    for (const value of ["-0.1", "1.1", "high", "0,5"]) {
      expect(validateEditImportance(value)).toBe("Use a number from 0 to 1.");
    }
  });
});

describe("buildUpdateInput", () => {
  const original = memory();
  const draft = draftFromMemory(original);

  test("sends only the content when nothing else changed", () => {
    expect(
      buildUpdateInput(original, { ...draft, content: "Ship daily" }, now),
    ).toEqual({ content: "Ship daily", relationship: "updates" });
  });

  test("sends changed tags and importance, including empty and zero", () => {
    expect(
      buildUpdateInput(original, { ...draft, importance: "0", tags: "" }, now),
    ).toEqual({
      content: "Ship on Fridays",
      importance: 0,
      relationship: "updates",
      tags: [],
    });
  });

  test("keeps an expiry or a start that is still ahead", () => {
    const validity = {
      validFrom: "2027-01-01T00:00:00.000Z",
      validUntil: "2027-02-01T00:00:00.000Z",
    };
    expect(buildUpdateInput(memory(validity), draft, now)).toMatchObject(
      validity,
    );
  });

  test("leaves out a window that is already past", () => {
    const input = buildUpdateInput(
      memory({
        validFrom: "2026-12-01T00:00:00.000Z",
        validUntil: "2026-12-10T00:00:00.000Z",
      }),
      draft,
      now,
    );
    expect(input).not.toHaveProperty("validFrom");
    expect(input).not.toHaveProperty("validUntil");
  });
});
