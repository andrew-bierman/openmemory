import type { D1Database } from "@cloudflare/workers-types";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sendBudget } from "./db/schema";

export interface EmailSender {
  send(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<{ messageId?: string } | void>;
}

export interface EmailDeliveryEnv {
  EMAIL?: EmailSender;
  EMAIL_FROM?: string;
  EMAIL_MODE?: "staging" | "production";
  EMAIL_RUN_ID?: string;
  EMAIL_RUN_EXPIRES_AT?: string;
  OPENMEMORY_ALLOW_SIGN_UP?: string;
  OPENMEMORY_AUTH_ALLOWED_EMAILS?: string;
  SEND_BUDGET_DB?: D1Database;
  AUTH_DB?: D1Database;
}

export interface OtpEmailInput {
  email: string;
  otp: string;
  type: "sign-in";
  expiresIn: number;
}

export type EmailDeliveryResult =
  { ok: true; status: 204 } | { ok: false; status: 400 | 429 | 502 | 503 };

const MAX_SEND_ATTEMPTS = 12;

/**
 * Atomically counts one send attempt against the run's budget. A first attempt
 * inserts the row, later ones increment it while it stays under the cap, keeps
 * the original expiry, and has not expired. Returns the new attempt count, or
 * undefined when the budget refuses the send.
 */
async function reserveAttempt(
  db: D1Database | undefined,
  runId: string,
  expiry: number,
  time: number,
): Promise<{ attempts: number } | undefined> {
  // A run that is already past its cutoff (or has no valid cutoff) never starts.
  if (!db || !(time < expiry)) return undefined;
  const [reserved] = await drizzle(db)
    .insert(sendBudget)
    .values({ runId, attempts: 1, expiresAt: expiry })
    .onConflictDoUpdate({
      target: sendBudget.runId,
      set: { attempts: sql`${sendBudget.attempts} + 1` },
      setWhere: and(
        lt(sendBudget.attempts, MAX_SEND_ATTEMPTS),
        eq(sendBudget.expiresAt, sql`excluded.expires_at`),
        gt(sendBudget.expiresAt, time),
      ),
    })
    .returning({ attempts: sendBudget.attempts });
  return reserved;
}

const emailPattern =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/;
const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const OTP_CODE_PATTERN = /^\d{6}$/;
const REDACT_EMAIL_PATTERN =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
const REDACT_OTP_PATTERN = /\b\d{6}\b/g;

export const isValidEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && emailPattern.test(value);

async function withinDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Deadline exceeded"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function emailDeliveryReady(
  env: EmailDeliveryEnv,
  now: () => number = Date.now,
): boolean {
  if (
    !env.EMAIL ||
    typeof env.EMAIL.send !== "function" ||
    !isValidEmail(env.EMAIL_FROM) ||
    (env.EMAIL_MODE !== "staging" && env.EMAIL_MODE !== "production")
  ) {
    return false;
  }
  const budgetEnforced =
    env.EMAIL_MODE === "staging" || Boolean(env.EMAIL_RUN_ID?.trim());
  if (!budgetEnforced) return true;

  const db = env.SEND_BUDGET_DB ?? env.AUTH_DB;
  const expiry = Date.parse(env.EMAIL_RUN_EXPIRES_AT ?? "");
  return !!(
    db &&
    RUN_ID_PATTERN.test(env.EMAIL_RUN_ID ?? "") &&
    Number.isFinite(expiry) &&
    expiry > now()
  );
}

function redactEmailError(
  error: unknown,
  otp: string,
  email: string,
): { errorName: string; errorMessage: string } {
  const errorName =
    error instanceof Error && error.name ? error.name : "UnknownError";
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Email delivery failed";
  const sanitized = rawMessage
    .replaceAll(otp, "[redacted-code]")
    .replaceAll(email, "[redacted-email]")
    .replace(REDACT_EMAIL_PATTERN, "[redacted-email]")
    .replace(REDACT_OTP_PATTERN, "[redacted-code]")
    .slice(0, 240);
  return { errorName, errorMessage: sanitized };
}

export async function sendOtpEmail(
  env: EmailDeliveryEnv,
  input: OtpEmailInput,
  deps: { now?: () => number; timeoutMs?: number } = {},
): Promise<EmailDeliveryResult> {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  if (!emailDeliveryReady(env, now)) return { ok: false, status: 503 };

  const normalizedGate = env.OPENMEMORY_ALLOW_SIGN_UP?.trim().toLowerCase();
  const gateOpen = normalizedGate !== "false" && normalizedGate !== "0";
  const recipients = gateOpen
    ? []
    : (env.OPENMEMORY_AUTH_ALLOWED_EMAILS ?? "")
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
  if (!gateOpen && (!recipients.length || !recipients.every(isValidEmail))) {
    return { ok: false, status: 503 };
  }

  const normalizedEmail =
    typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (
    !isValidEmail(normalizedEmail) ||
    (!gateOpen && !recipients.includes(normalizedEmail)) ||
    typeof input.otp !== "string" ||
    !OTP_CODE_PATTERN.test(input.otp) ||
    input.type !== "sign-in" ||
    input.expiresIn !== 300
  ) {
    return { ok: false, status: 400 };
  }

  const sender = env.EMAIL!;
  const from = env.EMAIL_FROM!;
  const budgetEnforced =
    env.EMAIL_MODE === "staging" || Boolean(env.EMAIL_RUN_ID?.trim());
  const expiry = Date.parse(env.EMAIL_RUN_EXPIRES_AT ?? "");
  const db = env.SEND_BUDGET_DB ?? env.AUTH_DB;

  try {
    return await withinDeadline(async (signal) => {
      if (budgetEnforced) {
        const time = now();
        const reserved = await reserveAttempt(
          db,
          env.EMAIL_RUN_ID ?? "",
          expiry,
          time,
        );
        if (!reserved || signal.aborted || now() >= expiry) {
          return { ok: false, status: 429 as const };
        }
      }
      const accepted = await sender.send({
        from,
        to: normalizedEmail,
        subject: "Your OpenMemory sign-in code",
        text: `Your OpenMemory sign-in code is ${input.otp}. It expires in 5 minutes. If you did not request this code, ignore this email.`,
      });
      if (
        signal.aborted ||
        typeof accepted?.messageId !== "string" ||
        !accepted.messageId.trim()
      ) {
        console.error(
          JSON.stringify({
            event: "email_send_error",
            status: 502,
            reason: signal.aborted ? "aborted" : "missing_message_id",
          }),
        );
        return { ok: false, status: 502 as const };
      }
      return { ok: true, status: 204 as const };
    }, timeoutMs);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "email_send_error",
        status: 502,
        reason: "provider_exception",
        ...redactEmailError(error, input.otp, normalizedEmail),
      }),
    );
    return { ok: false, status: 502 };
  }
}
