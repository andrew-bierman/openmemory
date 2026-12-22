import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import { parseDailySignupOtpCap, signUpAllowed } from "../src/passwordless";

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

describe("daily sign-up OTP budget", () => {
  const env = (values: Partial<Env> = {}) => values as Env;

  test("reserves half of the default daily total for unknown addresses", () => {
    expect(parseDailySignupOtpCap(env())).toBe(100);
    expect(
      parseDailySignupOtpCap(env({ OPENMEMORY_DAILY_OTP_EMAIL_CAP: "200" })),
    ).toBe(100);
  });

  test("honours an explicit sign-up override", () => {
    expect(
      parseDailySignupOtpCap(
        env({ OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP: "7" }),
      ),
    ).toBe(7);
  });

  test("never reserves more than the daily total", () => {
    expect(
      parseDailySignupOtpCap(
        env({
          OPENMEMORY_DAILY_OTP_EMAIL_CAP: "5",
          OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP: "50",
        }),
      ),
    ).toBe(5);
    expect(
      parseDailySignupOtpCap(env({ OPENMEMORY_DAILY_OTP_EMAIL_CAP: "5" })),
    ).toBe(5);
  });

  test("ignores overrides that are not a positive integer", () => {
    for (const value of ["0", "-1", "abc", ""]) {
      expect(
        parseDailySignupOtpCap(
          env({ OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP: value }),
        ),
      ).toBe(100);
    }
  });
});
