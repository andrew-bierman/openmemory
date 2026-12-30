import { describe, expect, test } from "vitest";
import {
  isRememberSubmitShortcut,
  removeRememberTag,
  summarizeRememberDraft,
} from "./remember-model";

describe("remember-model", () => {
  test("detects Cmd/Ctrl+Enter submit shortcuts only", () => {
    expect(
      isRememberSubmitShortcut({ ctrlKey: false, key: "Enter", metaKey: true }),
    ).toBe(true);
    expect(
      isRememberSubmitShortcut({ ctrlKey: true, key: "Enter", metaKey: false }),
    ).toBe(true);
    expect(
      isRememberSubmitShortcut({
        ctrlKey: false,
        key: "Enter",
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      isRememberSubmitShortcut({ ctrlKey: true, key: "s", metaKey: false }),
    ).toBe(false);
  });

  test("summarizes draft length, token estimate, and deduplicated tags", () => {
    expect(summarizeRememberDraft("   ", "")).toEqual({
      approxTokens: 0,
      chars: 0,
      tagCount: 0,
      tags: [],
    });
    expect(
      summarizeRememberDraft(
        "Deploy only after smoke suite passes.",
        "release, ci, release, ops",
      ),
    ).toEqual({
      approxTokens: 10,
      chars: 37,
      tagCount: 3,
      tags: ["release", "ci", "ops"],
    });
  });

  test("removes a tag case-insensitively while preserving order", () => {
    expect(removeRememberTag("work, project, release", "project")).toBe(
      "work, release",
    );
    expect(removeRememberTag("work", "WORK")).toBe("");
  });
});
