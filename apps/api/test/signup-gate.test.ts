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

  test("explicit false or 0 locks the deployment to invite-only allowlist mode", () => {
    for (const value of ["false", "FALSE", " false ", "0"]) {
      expect(signUpAllowed(env(value))).toBe(false);
    }
  });
});
