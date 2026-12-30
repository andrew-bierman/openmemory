import type { D1Database } from "@cloudflare/workers-types";
import { describe, expect, it, vi } from "vitest";
import {
  type EmailDeliveryEnv,
  type EmailSender,
  emailDeliveryReady,
  sendOtpEmail,
} from "../src/email-delivery";

const accepted = () =>
  Promise.resolve({ messageId: "<msg-1@biermancollective.com>" });

const makeEnv = (
  send: EmailSender["send"] = vi.fn(accepted),
): EmailDeliveryEnv => ({
  EMAIL: { send },
  EMAIL_FROM: "login@biermancollective.com",
  EMAIL_MODE: "production",
  OPENMEMORY_ALLOW_SIGN_UP: "false",
  OPENMEMORY_AUTH_ALLOWED_EMAILS: "recipient@example.test",
});

const payload = {
  email: "recipient@example.test",
  otp: "012345",
  type: "sign-in" as const,
  expiresIn: 300,
};

describe("single-worker OTP email delivery", () => {
  it("awaits acceptance and sends only fixed sender and bounded OTP content", async () => {
    const send = vi.fn(accepted);
    const env = makeEnv(send);
    expect(emailDeliveryReady(env)).toBe(true);
    const result = await sendOtpEmail(env, payload);
    expect(result).toEqual({ ok: true, status: 204 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      from: env.EMAIL_FROM,
      to: payload.email,
      subject: "Your OpenMemory sign-in code",
      text: "Your OpenMemory sign-in code is 012345. It expires in 5 minutes. If you did not request this code, ignore this email.",
    });
  });

  it.each([
    { ...payload, otp: "12345" },
    { ...payload, expiresIn: 301 },
    { ...payload, type: "reset-password" as never },
    // other@example.test is rejected when signup is closed (tested below)
    { ...payload, email: "other@example.test" },
    { ...payload, email: "a\r\nb@example.test" },
  ])("rejects invalid input without sending", async (input) => {
    const send = vi.fn(accepted);
    const result = await sendOtpEmail(
      { ...makeEnv(send), OPENMEMORY_ALLOW_SIGN_UP: "false" },
      input,
    );
    expect(result.ok).toBe(false);
    expect(result.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  // With signup closed the allowlist would reject these anyway, so open it to
  // exercise address validation itself.
  it.each([
    "a\r\nb@example.test",
    "recipient@example.test\r\nBcc: other@example.test",
    "not-an-address",
  ])("rejects a malformed address under open signup: %j", async (email) => {
    const send = vi.fn(accepted);
    const result = await sendOtpEmail(
      { ...makeEnv(send), OPENMEMORY_ALLOW_SIGN_UP: "true" },
      { ...payload, email },
    );
    expect(result).toEqual({ ok: false, status: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["EMAIL", "EMAIL_FROM", "EMAIL_MODE"] as const)(
    "fails closed for missing %s",
    async (key) => {
      const send = vi.fn(accepted);
      const env = { ...makeEnv(send), [key]: undefined };
      expect(emailDeliveryReady(env)).toBe(false);
      const result = await sendOtpEmail(env, payload);
      expect(result).toEqual({ ok: false, status: 503 });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("fails closed when allowlist is empty and signup is closed", async () => {
    const send = vi.fn(accepted);
    const result = await sendOtpEmail(
      {
        ...makeEnv(send),
        OPENMEMORY_ALLOW_SIGN_UP: "false",
        OPENMEMORY_AUTH_ALLOWED_EMAILS: "",
      },
      payload,
    );
    expect(result).toEqual({ ok: false, status: 503 });
    expect(send).not.toHaveBeenCalled();
  });

  it("allows open multi-tenant OTP delivery in production by default without allowlist", async () => {
    const send = vi.fn(accepted);
    const env: EmailDeliveryEnv = {
      EMAIL: { send },
      EMAIL_FROM: "login@biermancollective.com",
      EMAIL_MODE: "production",
    };
    expect(emailDeliveryReady(env)).toBe(true);
    const result = await sendOtpEmail(env, {
      ...payload,
      email: "external-user@example.test",
    });
    expect(result).toEqual({ ok: true, status: 204 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    () => Promise.reject(new Error("private provider error")),
    () => Promise.resolve({ messageId: "" }),
    () => Promise.resolve({ messageId: "   " }),
    () => Promise.resolve(undefined),
  ])("hides provider failure and never retries", async (provider) => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const send = vi.fn(provider);
      const result = await sendOtpEmail(makeEnv(send), payload);
      expect(result).toEqual({ ok: false, status: 502 });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("logs redacted provider diagnostics without leaking OTP or recipient email", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const send = vi.fn(() =>
        Promise.reject(
          new Error(
            `Domain unverified for ${payload.email} (code ${payload.otp})`,
          ),
        ),
      );
      const result = await sendOtpEmail(makeEnv(send), payload);
      expect(result).toEqual({ ok: false, status: 502 });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0] ?? "");
      expect(logged).toContain("email_send_error");
      expect(logged).toContain("Domain unverified");
      expect(logged).not.toContain(payload.otp);
      expect(logged).not.toContain(payload.email);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("bounds an EMAIL.send implementation that never resolves", async () => {
    const send = vi.fn(() => new Promise<{ messageId: string }>(() => {}));
    const result = await sendOtpEmail(makeEnv(send), payload, {
      timeoutMs: 25,
    });
    expect(result).toEqual({ ok: false, status: 502 });
  });

  it("requires staging budget and cutoff", async () => {
    const send = vi.fn(accepted);
    const env: EmailDeliveryEnv = {
      ...makeEnv(send),
      EMAIL_MODE: "staging",
    };
    expect(emailDeliveryReady(env)).toBe(false);
    expect(await sendOtpEmail(env, payload)).toEqual({
      ok: false,
      status: 503,
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("staging send budget boundaries", () => {
  const stage = (
    first: () => Promise<{ attempts: number } | null>,
    send: EmailSender["send"] = vi.fn(accepted),
  ): EmailDeliveryEnv => ({
    ...makeEnv(send),
    EMAIL_MODE: "staging",
    EMAIL_RUN_ID: "approved-test",
    EMAIL_RUN_EXPIRES_AT: "2026-10-18T00:00:00Z",
    SEND_BUDGET_DB: {
      prepare: () => ({
        bind() {
          return this;
        },
        // Drizzle reads RETURNING rows through `.raw()`.
        raw: async () => {
          const row = await first();
          return row ? [[row.attempts]] : [];
        },
      }),
    } as unknown as D1Database,
  });

  it("reserves before sending and refuses exhaustion", async () => {
    const first = vi.fn(async () => null);
    const send = vi.fn(accepted);
    expect(
      await sendOtpEmail(stage(first, send), payload, { now: () => 0 }),
    ).toEqual({ ok: false, status: 429 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not refund a failed provider attempt", async () => {
    const first = vi.fn(async () => ({ attempts: 1 }));
    const send = vi.fn(async () => {
      throw new Error("failure");
    });
    expect(
      await sendOtpEmail(stage(first, send), payload, { now: () => 0 }),
    ).toEqual({ ok: false, status: 502 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("fails closed on budget database error", async () => {
    const send = vi.fn(accepted);
    expect(
      await sendOtpEmail(
        stage(async () => {
          throw Error("database");
        }, send),
        payload,
        { now: () => 0 },
      ),
    ).toEqual({ ok: false, status: 502 });
    expect(send).not.toHaveBeenCalled();
  });

  it("will not send after a reservation finishes past deadline", async () => {
    let complete: (value: { attempts: number }) => void = () => {};
    const send = vi.fn(accepted);
    const result = await sendOtpEmail(
      stage(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
        send,
      ),
      payload,
      { now: () => 0, timeoutMs: 25 },
    );
    expect(result).toEqual({ ok: false, status: 502 });
    complete({ attempts: 1 });
    // Drain every continuation of the late reservation before looking.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).not.toHaveBeenCalled();
  });
});
