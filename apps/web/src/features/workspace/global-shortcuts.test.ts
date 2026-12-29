import { describe, expect, test } from "bun:test";
import {
  GO_CHORDS,
  isTypingTarget,
  resolveGlobalShortcut,
  SHORTCUT_GROUPS,
} from "./global-shortcuts";

describe("resolveGlobalShortcut", () => {
  test("g starts a chord and consumes the key", () => {
    expect(resolveGlobalShortcut({ key: "g" }, false)).toEqual({
      action: null,
      handled: true,
      pending: true,
    });
  });

  test("g then a letter navigates", () => {
    expect(resolveGlobalShortcut({ key: "b" }, true).action).toEqual({
      to: "/brain",
      type: "go",
    });
    expect(resolveGlobalShortcut({ key: "M" }, true).action).toEqual({
      to: "/",
      type: "go",
    });
  });

  test("every chord has a help entry", () => {
    const listed = SHORTCUT_GROUPS.flatMap((group) => group.shortcuts).filter(
      (shortcut) => shortcut.keys[0] === "G",
    );
    expect(listed).toHaveLength(Object.keys(GO_CHORDS).length);
  });

  test("an unknown second key cancels the chord and is handled normally", () => {
    expect(resolveGlobalShortcut({ key: "z" }, true)).toEqual({
      action: null,
      handled: false,
      pending: false,
    });
    expect(resolveGlobalShortcut({ key: "?" }, true).action).toEqual({
      type: "help",
    });
  });

  test("? opens help and c captures", () => {
    expect(resolveGlobalShortcut({ key: "?" }, false).action).toEqual({
      type: "help",
    });
    expect(resolveGlobalShortcut({ key: "c" }, false).action).toEqual({
      type: "capture",
    });
  });

  test("modifier keys and key repeat are left alone", () => {
    expect(
      resolveGlobalShortcut({ key: "c", metaKey: true }, false).handled,
    ).toBe(false);
    expect(
      resolveGlobalShortcut({ ctrlKey: true, key: "g" }, false).handled,
    ).toBe(false);
    expect(
      resolveGlobalShortcut({ key: "c", repeat: true }, false).handled,
    ).toBe(false);
  });

  test("typing in a field never triggers a shortcut", () => {
    expect(
      resolveGlobalShortcut({ key: "c", target: { tagName: "INPUT" } }, false)
        .handled,
    ).toBe(false);
    expect(
      resolveGlobalShortcut(
        { key: "g", target: { isContentEditable: true } },
        false,
      ).handled,
    ).toBe(false);
  });
});

describe("isTypingTarget", () => {
  test("elements inside a dialog or menu own the keyboard", () => {
    const inside = {
      closest: (selector: string) => (selector.includes("dialog") ? {} : null),
      tagName: "DIV",
    };
    expect(isTypingTarget(inside)).toBe(true);
    expect(isTypingTarget({ closest: () => null, tagName: "DIV" })).toBe(false);
  });

  test("non-objects are not typing targets", () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
  });
});
