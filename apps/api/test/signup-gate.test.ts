import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import { signUpAllowed } from "../src/passwordless";

describe("signup gate polarity", () => {
  const env = (value?: string) => ({ OPENMEMORY_ALLOW_SIGN_UP: value }) as Env;

  test("multi-tenant self-serve signup is open by default", () => {
    for (const value of [undefined, "", "true", "1", "yes"]) {
      expect(signUpAllowed(env(value))).toBe(true);
    }
  });

  test("explicit false locks the deployment to invite-only allowlist mode", () => {
    expect(signUpAllowed(env("false"))).toBe(false);
  });
});
