import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAuthEmailWorker,
  type EmailEnv,
  type EmailSender,
} from "../src/worker";

const accepted = () =>
  Promise.resolve({ messageId: "<msg-1@biermancollective.com>" });
const makeEnv = (send: EmailSender["send"] = vi.fn(accepted)): EmailEnv => ({
  EMAIL: { send },
  AUTH_EMAIL_FROM: "login@example.test",
  AUTH_EMAIL_MODE: "production",
  AUTH_EMAIL_ALLOWED_RECIPIENTS: "recipient@example.test",
});
const payload = {
  email: "recipient@example.test",
  otp: "012345",
  type: "sign-in",
  expiresIn: 300,
};
const request = (body: unknown = payload) =>
  new Request("https://auth-email.internal/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
afterEach(() => vi.useRealTimers());
describe("private OTP delivery", () => {
  it("awaits acceptance and sends only fixed sender and bounded OTP content", async () => {
    const send = vi.fn(accepted);
    const env = makeEnv(send);
    const result = await createAuthEmailWorker().fetch(request(), env);
    expect(result.status).toBe(204);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      from: env.AUTH_EMAIL_FROM,
      to: payload.email,
      subject: "Your OpenMemory sign-in code",
      text: "Your OpenMemory sign-in code is 012345. It expires in 5 minutes. If you did not request this code, ignore this email.",
    });
    expect(await result.text()).toBe("");
  });
  it.each([
    { ...payload, otp: "12345" },
    { ...payload, expiresIn: 301 },
    { ...payload, type: "reset-password" },
    { ...payload, email: "other@example.test" },
    { ...payload, from: "attacker@example.test" },
    { ...payload, email: "a\r\nb@example.test" },
    "x".repeat(2049),
  ])("rejects invalid input without sending", async (body) => {
    const send = vi.fn(accepted);
    expect(
      (await createAuthEmailWorker().fetch(request(body), makeEnv(send))).ok,
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    "EMAIL",
    "AUTH_EMAIL_FROM",
    "AUTH_EMAIL_MODE",
    "AUTH_EMAIL_ALLOWED_RECIPIENTS",
  ])("fails closed for missing %s", async (key) => {
    const send = vi.fn(accepted);
    expect(
      (
        await createAuthEmailWorker().fetch(request(), {
          ...makeEnv(send),
          [key]: undefined,
        })
      ).status,
    ).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects other methods and paths", async () => {
    const worker = createAuthEmailWorker();
    const env = makeEnv();
    expect(
      (await worker.fetch(new Request("https://auth-email.internal/send"), env))
        .status,
    ).toBe(405);
    expect(
      (
        await worker.fetch(
          new Request("https://auth-email.internal/other", { method: "POST" }),
          env,
        )
      ).status,
    ).toBe(404);
  });
  it.each([
    () => Promise.reject(new Error("private provider error")),
    () => Promise.resolve({ messageId: "" }),
    () => Promise.resolve({ messageId: "   " }),
    () => Promise.resolve(undefined),
  ])("hides provider failure and never retries", async (provider) => {
    const send = vi.fn(provider);
    const response = await createAuthEmailWorker().fetch(
      request(),
      makeEnv(send),
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("Delivery unavailable");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("bounds an EMAIL.send implementation that never resolves", async () => {
    vi.useFakeTimers();
    const send = vi.fn(() => new Promise<{ messageId: string }>(() => {}));
    const pending = createAuthEmailWorker().fetch(request(), makeEnv(send));
    await vi.advanceTimersByTimeAsync(10001);
    expect((await pending).status).toBe(502);
  });
  it("requires staging budget and cutoff", async () => {
    const send = vi.fn(accepted);
    expect(
      (
        await createAuthEmailWorker().fetch(request(), {
          ...makeEnv(send),
          AUTH_EMAIL_MODE: "staging",
        })
      ).status,
    ).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });
});
describe("staging boundaries", () => {
  const stage = (
    first: () => Promise<{ attempts: number } | null>,
    send: EmailSender["send"] = vi.fn(accepted),
  ): EmailEnv => ({
    ...makeEnv(send),
    AUTH_EMAIL_MODE: "staging",
    AUTH_EMAIL_RUN_ID: "approved-test",
    AUTH_EMAIL_RUN_EXPIRES_AT: "2026-10-18T00:00:00Z",
    SEND_BUDGET_DB: {
      prepare: () => ({
        bind() {
          return this;
        },
        first: first as never,
      }),
    },
  });
  it("reserves before sending and refuses exhaustion", async () => {
    const first = vi.fn(async () => null);
    const send = vi.fn(accepted);
    expect(
      (
        await createAuthEmailWorker({ now: () => 0 }).fetch(
          request(),
          stage(first, send),
        )
      ).status,
    ).toBe(429);
    expect(first).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it("does not refund a failed provider attempt", async () => {
    const first = vi.fn(async () => ({ attempts: 1 }));
    const send = vi.fn(async () => {
      throw new Error("failure");
    });
    expect(
      (
        await createAuthEmailWorker({ now: () => 0 }).fetch(
          request(),
          stage(first, send),
        )
      ).status,
    ).toBe(502);
    expect(first).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
  it("fails closed on budget database error", async () => {
    const send = vi.fn(accepted);
    expect(
      (
        await createAuthEmailWorker({ now: () => 0 }).fetch(
          request(),
          stage(async () => {
            throw Error("database");
          }, send),
        )
      ).status,
    ).toBe(502);
    expect(send).not.toHaveBeenCalled();
  });
  it("will not send after a reservation finishes past deadline", async () => {
    vi.useFakeTimers();
    let complete: (value: { attempts: number }) => void = () => {};
    const send = vi.fn(accepted);
    const result = createAuthEmailWorker({ now: () => 0 }).fetch(
      request(),
      stage(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
        send,
      ),
    );
    await vi.advanceTimersByTimeAsync(10001);
    expect((await result).status).toBe(502);
    complete({ attempts: 1 });
    await vi.advanceTimersByTimeAsync(1);
    expect(send).not.toHaveBeenCalled();
  });
});
