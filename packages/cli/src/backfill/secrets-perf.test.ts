import { describe, expect, test } from "bun:test";
import {
  clean,
  hasSecret,
  REMOVED,
  redactEmails,
  removeSecretLines,
  safeText,
} from "./secrets";

describe("secrets fast paths", () => {
  test("clean returns plain ASCII unchanged while stripping control, CRLF, ANSI, and surrogates", () => {
    const plain = "Simple line with tabs\tand newlines\nonly.";
    expect(clean(plain)).toBe(plain);
    expect(clean("a\r\nb\rc")).toBe("a\nb\nc");
    expect(clean("\x1B[32mgreen\x1B[0m\u200B")).toBe("green");
    expect(clean("keep\u200Djoiner")).toBe("keep\u200Djoiner");
  });

  test("single-pass opaque token detection preserves camelCase exemption and catches mixed entropy", () => {
    const camel = "ThisIsALongCamelCaseIdentifierWithoutDigitsAtAll";
    expect(hasSecret(camel)).toBe(false);
    expect(safeText(camel)).toBe(camel);

    const mixedRandom = "a9B2c8D4e7F1g6H3i5J0k2L8m4N6p1Q9r3S7";
    expect(hasSecret(`value ${mixedRandom} end`)).toBe(true);
    expect(removeSecretLines(`ok\nvalue ${mixedRandom} end\nafter`)).toEqual({
      text: `ok\n${REMOVED}\nafter`,
      removed: 1,
    });
  });

  test("redactEmails fast-paths strings without @ or % while still redacting %40", () => {
    const noAt = "No email address or percent sign here.";
    expect(redactEmails(noAt)).toBe(noAt);
    expect(redactEmails("encoded user%40example.com address")).toBe(
      "encoded [email] address",
    );
  });
});
