interface BudgetStatement {
  bind(...values: (string | number)[]): BudgetStatement;
  first<T>(): Promise<T | null>;
}
export interface EmailSender {
  send(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<{ messageId?: string } | void>;
}
export interface EmailEnv {
  EMAIL?: EmailSender;
  AUTH_EMAIL_FROM?: string;
  AUTH_EMAIL_MODE?: "staging" | "production";
  AUTH_EMAIL_ALLOWED_RECIPIENTS?: string;
  OPENMEMORY_ALLOW_SIGN_UP?: string;
  AUTH_EMAIL_RUN_ID?: string;
  AUTH_EMAIL_RUN_EXPIRES_AT?: string;
  SEND_BUDGET_DB?: { prepare(query: string): BudgetStatement };
}
export const RESERVE_ATTEMPT_SQL = `INSERT INTO send_budget (run_id, attempts, expires_at)
SELECT ?, 1, ? WHERE ? < ?
ON CONFLICT(run_id) DO UPDATE SET attempts = attempts + 1
WHERE attempts < 12 AND expires_at = excluded.expires_at AND expires_at > ?
RETURNING attempts`;
const emailPattern =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/;
const isEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && emailPattern.test(value);
async function boundedText(
  body: ReadableStream<Uint8Array> | null,
  maximum: number,
  signal: AbortSignal,
) {
  if (!body) throw new Error("Missing body");
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new Error("Body too large");
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    void reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
async function withinDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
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
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export function createAuthEmailWorker(
  deps: { now?: () => number } = {},
) {
  const now = deps.now ?? Date.now;
  return {
    async fetch(request: Request, env: EmailEnv): Promise<Response> {
      const fail = (status: number) =>
        new Response("Delivery unavailable", {
          status,
          headers: { "cache-control": "no-store" },
        });
      if (new URL(request.url).pathname !== "/send") return fail(404);
      if (request.method !== "POST") return fail(405);
      const gateOpen = env.OPENMEMORY_ALLOW_SIGN_UP === "true";
      // Staging reserved the budget before; open registration now requires
      // it too, so a single predicate keeps both checks in lockstep.
      const budgetEnforced = env.AUTH_EMAIL_MODE === "staging" || gateOpen;
      const recipients = gateOpen
        ? []
        : (env.AUTH_EMAIL_ALLOWED_RECIPIENTS ?? "")
            .split(",")
            .map((value) => value.trim().toLowerCase());
      const sender = env.EMAIL;
      const from = env.AUTH_EMAIL_FROM;
      if (
        !sender ||
        typeof sender.send !== "function" ||
        !isEmail(from) ||
        (!gateOpen && (!recipients.length || !recipients.every(isEmail))) ||
        !["staging", "production"].includes(env.AUTH_EMAIL_MODE ?? "")
      )
        return fail(503);
      const expiry = Date.parse(env.AUTH_EMAIL_RUN_EXPIRES_AT ?? "");
      if (
        budgetEnforced &&
        (!env.SEND_BUDGET_DB ||
          !/^[a-zA-Z0-9_-]{1,80}$/.test(env.AUTH_EMAIL_RUN_ID ?? "") ||
          !Number.isFinite(expiry) ||
          expiry <= now())
      )
        return fail(503);
      if (
        request.headers.get("content-type")?.split(";")[0]?.trim() !==
        "application/json"
      )
        return fail(400);
      let input: {
        email: string;
        otp: string;
        type: string;
        expiresIn: number;
      };
      try {
        input = JSON.parse(
          await withinDeadline((signal) =>
            boundedText(request.body, 1024, signal),
          ),
        );
        if (
          !input ||
          typeof input !== "object" ||
          Object.keys(input).sort().join(",") !== "email,expiresIn,otp,type" ||
          !isEmail(input.email) ||
          (!gateOpen && !recipients.includes(input.email.toLowerCase())) ||
          typeof input.otp !== "string" ||
          !/^\d{6}$/.test(input.otp) ||
          input.type !== "sign-in" ||
          input.expiresIn !== 300
        )
          return fail(400);
      } catch {
        return fail(400);
      }
      try {
        return await withinDeadline(async (signal) => {
          if (budgetEnforced) {
            const time = now();
            const reserved = await env.SEND_BUDGET_DB?.prepare(
              RESERVE_ATTEMPT_SQL,
            )
              .bind(env.AUTH_EMAIL_RUN_ID ?? "", expiry, time, expiry, time)
              .first<{ attempts: number }>();
            if (!reserved || signal.aborted || now() >= expiry)
              return fail(429);
          }
          const accepted = await sender.send({
            from,
            to: input.email.toLowerCase(),
            subject: "Your OpenMemory sign-in code",
            text: `Your OpenMemory sign-in code is ${input.otp}. It expires in 5 minutes. If you did not request this code, ignore this email.`,
          });
          if (
            signal.aborted ||
            typeof accepted?.messageId !== "string" ||
            !accepted.messageId.trim()
          )
            return fail(502);
          return new Response(null, {
            status: 204,
            headers: { "cache-control": "no-store" },
          });
        });
      } catch {
        return fail(502);
      }
    },
  };
}
export default createAuthEmailWorker();
