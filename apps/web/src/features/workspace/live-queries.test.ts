import { afterEach, describe, expect, test } from "vitest";
import { focusManager } from "@tanstack/react-query";
import {
  LIVE_PAGED_QUERY,
  listenForWindowFocus,
  MAX_FOCUS_REFETCH_PAGES,
  shouldRefreshPagesAfterStats,
} from "./live-queries";

const pages = (count: number) => ({
  state: { data: { pages: Array.from({ length: count }, () => ({})) } },
});

describe("focus refetching", () => {
  test("short lists refetch on focus, long ones do not", () => {
    const { refetchOnWindowFocus } = LIVE_PAGED_QUERY;
    expect(refetchOnWindowFocus({ state: {} })).toBe(true);
    expect(refetchOnWindowFocus(pages(MAX_FOCUS_REFETCH_PAGES))).toBe(true);
    expect(refetchOnWindowFocus(pages(MAX_FOCUS_REFETCH_PAGES + 1))).toBe(
      false,
    );
  });

  test("changed stats reload only settled lists older than the stats", () => {
    const query = (overrides: object = {}, domain = "memories") => ({
      queryKey: ["openmemory", domain, "pages"],
      state: {
        data: {},
        dataUpdatedAt: 100,
        fetchStatus: "idle",
        ...overrides,
      },
    });
    expect(shouldRefreshPagesAfterStats(query(), 200)).toBe(true);
    expect(shouldRefreshPagesAfterStats(query({}, "graph-edges"), 200)).toBe(
      true,
    );
    expect(shouldRefreshPagesAfterStats(query({}, "lens-graph"), 200)).toBe(
      true,
    );
    // Recall is metered and must never be reloaded behind the user's back.
    expect(shouldRefreshPagesAfterStats(query({}, "context"), 200)).toBe(false);
    expect(
      shouldRefreshPagesAfterStats(query({ fetchStatus: "fetching" }), 200),
    ).toBe(false);
    expect(
      shouldRefreshPagesAfterStats(query({ dataUpdatedAt: 300 }), 200),
    ).toBe(false);
    expect(shouldRefreshPagesAfterStats(query({ data: undefined }), 200)).toBe(
      false,
    );
  });
});

describe("listenForWindowFocus", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  afterEach(() => {
    if (original) {
      Object.defineProperty(globalThis, "window", original);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
    listenForWindowFocus();
  });

  test("window focus counts as focus, not only visibilitychange", () => {
    const target = new EventTarget();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: target,
    });
    let calls = 0;
    const unsubscribe = focusManager.subscribe(() => {
      calls += 1;
    });
    listenForWindowFocus();
    target.dispatchEvent(new Event("focus"));
    target.dispatchEvent(new Event("visibilitychange"));
    unsubscribe();
    expect(calls).toBe(2);
  });
});
