import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import { isUnresolved, toLoadState, withFallbackState } from "./load-state";

describe("toLoadState", () => {
  test("a resolved zero or empty list is ready, not loading", () => {
    for (const data of [0, "", false, []]) {
      expect(toLoadState({ data, isError: false }, false)).toBe("ready");
    }
  });

  test("keeps showing data after a failed background refetch", () => {
    expect(toLoadState({ data: { total: 3 }, isError: true }, false)).toBe(
      "ready",
    );
  });

  test("treats a failure swallowed into null as an error", () => {
    expect(toLoadState({ data: null, isError: false }, false)).toBe("error");
    expect(toLoadState({ data: undefined, isError: true }, false)).toBe(
      "error",
    );
  });

  test("tells a pending query from one that will never run", () => {
    const pending = { data: undefined, isError: false };
    expect(toLoadState(pending, true)).toBe("loading");
    expect(toLoadState(pending, false)).toBe("disabled");
  });

  test("follows a real query through load, refetch and refetch failure", async () => {
    const client = new QueryClient();
    let respond: () => Promise<number> = () => Promise.resolve(0);
    const observer = new QueryObserver(client, {
      queryFn: () => respond(),
      queryKey: ["count"],
      retry: false,
    });
    const state = () => {
      const result = observer.getCurrentResult();
      return toLoadState(result, isUnresolved(result));
    };
    const seen: string[] = [];
    const unsubscribe = observer.subscribe(() => seen.push(state()));
    expect(state()).toBe("loading");
    await observer.refetch();
    expect(state()).toBe("ready");
    seen.length = 0;
    respond = () => Promise.reject(new Error("offline"));
    await observer.refetch();
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(new Set([...seen, state()])).toEqual(new Set(["ready"]));
    unsubscribe();
    client.clear();
  });
});

test("withFallbackState waits for the preferred source, then falls back", () => {
  expect(withFallbackState("loading", "ready")).toBe("loading");
  expect(withFallbackState("ready", "error")).toBe("ready");
  expect(withFallbackState("error", "ready")).toBe("ready");
  expect(withFallbackState("error", "loading")).toBe("loading");
  expect(withFallbackState("disabled", "disabled")).toBe("disabled");
});
