import { describe, expect, test } from "vitest";
import { parseLensParam, validateLensSearch } from "./lens-search";

describe("lens search param", () => {
  test.each([
    ["coding", "coding"],
    ["my-lens_2", "my-lens_2"],
    [2026, "2026"],
    [true, "true"],
  ])("reads %p as a lens id", (value, id) => {
    expect(parseLensParam(value)).toBe(id);
    expect(validateLensSearch({ lens: value })).toEqual({ lens: id });
  });

  test.each([undefined, null, "", "Coding", "a b", -1, 1.5, ["coding"], {}])(
    "drops %p",
    (value) => {
      expect(validateLensSearch({ lens: value })).toEqual({});
    },
  );
});
