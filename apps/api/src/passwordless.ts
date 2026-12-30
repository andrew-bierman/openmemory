import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { parseUserOutput } from "better-auth/db";
import { emailOTP } from "better-auth/plugins";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import {
  authAccount,
  authSession,
  authUser,
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  passwordlessOtp,
  passwordlessThrottle,
} from "./db/schema";
import { emailDeliveryReady, sendOtpEmail } from "./email-delivery";
import type { Env } from "./env";
import { nextUtcMidnightIso, utcDayKey } from "./plans";

const TEXT_ENCODER = new TextEncoder();
const PASSWORD_PATH_PATTERN = /password/;
const OTP_CODE_PATTERN = /^\d{6}$/;
const MAX_HMAC_KEY_CACHE_ENTRIES = 16;
const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, value) =>
  value.toString(16).padStart(2, "0"),
);

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

export function clearPasswordlessKeyCache() {
  hmacKeyCache.clear();
}

function getHmacSigningKey(secret: string): Promise<CryptoKey> {
  const existing = hmacKeyCache.get(secret);
  if (existing) {
    hmacKeyCache.delete(secret);
    hmacKeyCache.set(secret, existing);
    return existing;
  }
  const pending = crypto.subtle
    .importKey(
      "raw",
      TEXT_ENCODER.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    .catch((error) => {
      if (hmacKeyCache.get(secret) === pending) {
        hmacKeyCache.delete(secret);
      }
      throw error;
    });
  if (hmacKeyCache.size >= MAX_HMAC_KEY_CACHE_ENTRIES) {
    const oldest = hmacKeyCache.keys().next().value;
    if (oldest !== undefined) hmacKeyCache.delete(oldest);
  }
  hmacKeyCache.set(secret, pending);
  return pending;
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (const byte of bytes) {
    out += HEX_BYTE_TABLE[byte];
  }
  return out;
}

export function isAllowedAuthEmail(env: Env, email: string) {
  const raw = env.OPENMEMORY_AUTH_ALLOWED_EMAILS;
  if (!raw) return false;
  const target = email.trim().toLowerCase();
  if (!target) return false;
  return raw.split(",").some((value) => value.trim().toLowerCase() === target);
}

export async function isAllowedAuthUser(env: Env, userId: string) {
  if (!env.AUTH_DB) return false;
  const [user] = await drizzle(env.AUTH_DB)
    .select({
      email: authUser.email,
      emailVerified: authUser.emailVerified,
    })
    .from(authUser)
    .where(eq(authUser.id, userId))
    .limit(1);
  if (!user?.emailVerified) return false;
  return signUpAllowed(env) || isAllowedAuthEmail(env, user.email);
}

export function signUpAllowed(env: Env) {
  const normalized = env.OPENMEMORY_ALLOW_SIGN_UP?.trim().toLowerCase();
  return normalized !== "false" && normalized !== "0";
}

function parseDailyOtpCap(env: Env) {
  const parsed = Number.parseInt(env.OPENMEMORY_DAILY_OTP_EMAIL_CAP ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 200;
}

/**
 * Daily sends charged to addresses that have no account yet. Clamped to the
 * total cap so the reserved sign-up share can never widen daily email spend.
 */
export function parseDailySignupOtpCap(env: Env) {
  const parsed = Number.parseInt(
    env.OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP ?? "",
    10,
  );
  const requested = Number.isFinite(parsed) && parsed > 0 ? parsed : 100;
  return Math.min(requested, parseDailyOtpCap(env));
}

export function passwordlessReady(env: Env) {
  return !!(
    env.AUTH_DB &&
    emailDeliveryReady(env) &&
    env.BETTER_AUTH_SECRET &&
    (signUpAllowed(env) || (env.OPENMEMORY_AUTH_ALLOWED_EMAILS ?? "").trim())
  );
}

const unavailable = () =>
  new APIError("SERVICE_UNAVAILABLE", { message: "Sign-in is unavailable." });
const invalid = () =>
  new APIError("BAD_REQUEST", {
    message: "Unable to sign in. Request a new code and try again.",
  });

export async function digestPasswordlessValue(env: Env, value: string) {
  const key = await getHmacSigningKey(env.BETTER_AUTH_SECRET ?? "");
  const hash = await crypto.subtle.sign(
    "HMAC",
    key,
    TEXT_ENCODER.encode(value),
  );
  return toHex(hash);
}

const digest = digestPasswordlessValue;

async function throttle(
  env: Env,
  headers: Headers | undefined,
  email: string,
  action: "send" | "verify",
  /**
   * Asked only once the caller's IP and address are within their limits: the
   * account search is unindexed, so a refused request must not run it.
   */
  isKnownAddress?: () => Promise<boolean>,
) {
  const db = env.AUTH_DB;
  if (!passwordlessReady(env) || !db) throw unavailable();
  // Only Cloudflare's overwritten connecting-IP header is trusted. Missing IPs
  // share a conservative bucket, including server API calls without headers.
  const ip = headers?.get("cf-connecting-ip") ?? "unknown";
  const window = action === "send" ? 900_000 : 300_000;
  const now = Date.now();
  const orm = drizzle(db);
  await Promise.all([
    orm
      .delete(passwordlessThrottle)
      .where(lte(passwordlessThrottle.expiresAt, now)),
    orm.delete(passwordlessOtp).where(lte(passwordlessOtp.expiresAt, now)),
  ]);
  const buckets: Array<readonly [string, string, number, number]> = [
    ["ip", ip, action === "send" ? 10 : 30, now + window],
    ["email", email, action === "send" ? 3 : 5, now + window],
  ];
  const consume = async () => {
    for (const [kind, value, maximum, expiresAt] of buckets.splice(0)) {
      const key = await digest(env, `throttle:${action}:${kind}:${value}`);
      const [row] = await orm
        .insert(passwordlessThrottle)
        .values({ key, count: 1, expiresAt })
        .onConflictDoUpdate({
          target: passwordlessThrottle.key,
          set: {
            count: sql`CASE WHEN ${passwordlessThrottle.expiresAt} <= ${now} THEN 1 ELSE ${passwordlessThrottle.count} + 1 END`,
            expiresAt: sql`CASE WHEN ${passwordlessThrottle.expiresAt} <= ${now} THEN excluded.expires_at ELSE ${passwordlessThrottle.expiresAt} END`,
          },
        })
        .returning({ count: passwordlessThrottle.count });
      if (!row || row.count > maximum)
        throw new APIError("TOO_MANY_REQUESTS", {
          message: "Please wait before trying again.",
        });
    }
  };
  await consume();
  const knownAddress = (await isKnownAddress?.()) ?? false;
  if (action === "send" && signUpAllowed(env)) {
    // Unknown addresses spend a reserved share of the daily budget first, so a
    // sign-up flood cannot exhaust what returning users need. It is charged
    // before global_daily so a refused attempt spends none of the total budget.
    if (!knownAddress) {
      buckets.push([
        "signup_daily",
        utcDayKey(now),
        parseDailySignupOtpCap(env),
        Date.parse(nextUtcMidnightIso(now)),
      ]);
    }
    buckets.push([
      "global_daily",
      utcDayKey(now),
      parseDailyOtpCap(env),
      Date.parse(nextUtcMidnightIso(now)),
    ]);
  }
  await consume();
  return { orm };
}

/**
 * Every account on a lowercased address, the one to sign in to first. A row
 * written without lowercasing keeps its capitals, which an exact match misses.
 */
function accountsForEmail(orm: ReturnType<typeof drizzle>, email: string) {
  return orm
    .select({ id: authUser.id, emailVerified: authUser.emailVerified })
    .from(authUser)
    .where(sql`lower(${authUser.email}) = ${email}`)
    .orderBy(
      sql`${authUser.email} = ${email} desc`,
      sql`${authUser.emailVerified} desc`,
      authUser.createdAt,
    );
}

/**
 * Marks unverified accounts verified and removes every way into it that was
 * set up before. Nothing proved those belonged to the owner of the address.
 * One batch for all of them, so none is verified with old access still in place
 * and a failure leaves every account as it was.
 */
async function claimUnverifiedUsers(
  orm: ReturnType<typeof drizzle>,
  userIds: string[],
) {
  const claim = (userId: string) => [
    orm.delete(deviceCode).where(eq(deviceCode.userId, userId)),
    orm.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
    orm.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
    orm.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
    orm.delete(oauthClient).where(eq(oauthClient.userId, userId)),
    orm.delete(authAccount).where(eq(authAccount.userId, userId)),
    orm.delete(authSession).where(eq(authSession.userId, userId)),
    orm
      .update(authUser)
      .set({ emailVerified: true, updatedAt: new Date() })
      .where(eq(authUser.id, userId)),
  ];
  const [first, ...rest] = userIds.flatMap(claim);
  if (first) await orm.batch([first, ...rest]);
}

export function passwordlessGuard(env: Env) {
  return createAuthMiddleware(async (ctx) => {
    const path = ctx.path ?? "";
    // OTP proves the intended recipient independently of any existing cookie.
    // A legacy unverified or removed session must not prevent signing in again.
    const isOtpSignIn =
      path === "/email-otp/send-verification-otp" ||
      path === "/sign-in/email-otp";
    if (ctx.headers?.has("cookie") && path !== "/sign-out" && !isOtpSignIn) {
      const session = await getSessionFromCtx(ctx, {
        disableCookieCache: true,
      });
      if (
        session &&
        !signUpAllowed(env) &&
        !(await isAllowedAuthUser(env, session.user.id))
      ) {
        throw new APIError("FORBIDDEN", { message: "Sign-in is unavailable." });
      }
    }
    if (
      PASSWORD_PATH_PATTERN.test(path) ||
      path === "/sign-up/email" ||
      path === "/sign-in/email" ||
      path === "/change-email" ||
      (path === "/update-user" && ctx.body?.email)
    ) {
      throw new APIError("FORBIDDEN", {
        message: "This authentication method is disabled.",
      });
    }
  });
}

export function passwordlessPlugin(env: Env) {
  const plugin = emailOTP({
    disableSignUp: true,
    storeOTP: "hashed",
    expiresIn: 300,
    allowedAttempts: 5,
    async sendVerificationOTP() {
      throw unavailable();
    },
  });
  // 1.6.14's native verification uses read then delete, which is not atomic on
  // D1. Expose only these two endpoints, using atomic SQL consumption instead.
  return {
    ...plugin,
    endpoints: {
      sendVerificationOTP: createAuthEndpoint(
        "/email-otp/send-verification-otp",
        {
          method: "POST",
          body: z.object({
            email: z.string().email().max(254),
            type: z.literal("sign-in"),
          }),
        },
        async (ctx) => {
          const email = ctx.body.email.trim().toLowerCase();
          // The address is classified before the daily budgets are charged: unknown
          // sign-ups spend only the reserved share of the daily budget. The readiness
          // guard keeps an unconfigured deployment on the generic 503 path.
          let user:
            Awaited<ReturnType<typeof accountsForEmail>>[number] | undefined;
          const { orm } = await throttle(
            env,
            ctx.headers,
            email,
            "send",
            async () => {
              // `throttle` has already refused a deployment without the database.
              if (env.AUTH_DB)
                [user] = await accountsForEmail(drizzle(env.AUTH_DB), email);
              return !!user;
            },
          );
          if (!signUpAllowed(env)) {
            if (!isAllowedAuthEmail(env, email) || !user)
              return ctx.json({ success: true });
          }
          const bytes = new Uint32Array(1);
          // Rejection sampling avoids modulo bias in six-digit codes.
          do {
            crypto.getRandomValues(bytes);
          } while ((bytes[0] ?? 0) >= 4_294_000_000);
          const otp = String((bytes[0] ?? 0) % 1_000_000).padStart(6, "0");
          const hash = await digest(env, `otp:${email}:${otp}`);
          await orm
            .insert(passwordlessOtp)
            .values({
              email,
              hash,
              expiresAt: Date.now() + 300_000,
              attempts: 0,
            })
            .onConflictDoUpdate({
              target: passwordlessOtp.email,
              set: {
                hash: sql`excluded.hash`,
                expiresAt: sql`excluded.expires_at`,
                attempts: 0,
              },
            });
          let delivery: Awaited<ReturnType<typeof sendOtpEmail>> | null = null;
          try {
            delivery = await sendOtpEmail(env, {
              email,
              otp,
              type: "sign-in",
              expiresIn: 300,
            });
            if (!delivery.ok) throw unavailable();
          } catch {
            await orm
              .delete(passwordlessOtp)
              .where(
                and(
                  eq(passwordlessOtp.email, email),
                  eq(passwordlessOtp.hash, hash),
                ),
              );
            const openSignUp = signUpAllowed(env);
            console.error(
              JSON.stringify({
                event: "otp_email_delivery_failed",
                status: delivery?.status ?? 502,
                openSignUp,
              }),
            );
            // In open multi-tenant signup mode every valid email is eligible,
            // so surfacing delivery outages avoids showing a dead OTP form.
            // In invite-only mode preserve the generic 200 response to prevent
            // account enumeration between invited and unknown addresses.
            if (openSignUp) {
              if (delivery?.status === 429) {
                throw new APIError("TOO_MANY_REQUESTS", {
                  message:
                    "Sign-in email rate limit reached. Please try again later.",
                });
              }
              throw new APIError("SERVICE_UNAVAILABLE", {
                message:
                  "Unable to send sign-in email right now. Please try again later.",
              });
            }
          }
          return ctx.json({ success: true });
        },
      ),
      signInEmailOTP: createAuthEndpoint(
        "/sign-in/email-otp",
        {
          method: "POST",
          body: z.object({
            email: z.string().email().max(254),
            otp: z.string().regex(OTP_CODE_PATTERN),
          }),
        },
        async (ctx) => {
          const email = ctx.body.email.trim().toLowerCase();
          const { orm } = await throttle(env, ctx.headers, email, "verify");
          const hash = await digest(env, `otp:${email}:${ctx.body.otp}`);
          const now = Date.now();
          // Batch is transactional on D1. Wrong attempts cannot resurrect a used
          // code; exactly one DELETE can return the successfully consumed row.
          const [, consumed] = await orm.batch([
            orm
              .update(passwordlessOtp)
              .set({ attempts: sql`${passwordlessOtp.attempts} + 1` })
              .where(
                and(
                  eq(passwordlessOtp.email, email),
                  gt(passwordlessOtp.expiresAt, now),
                ),
              ),
            orm
              .delete(passwordlessOtp)
              .where(
                and(
                  eq(passwordlessOtp.email, email),
                  eq(passwordlessOtp.hash, hash),
                  gt(passwordlessOtp.expiresAt, now),
                  lte(passwordlessOtp.attempts, 5),
                ),
              )
              .returning({ email: passwordlessOtp.email }),
          ]);
          if (
            !consumed.length ||
            (!signUpAllowed(env) && !isAllowedAuthEmail(env, email))
          )
            throw invalid();
          const accounts = await accountsForEmail(orm, email);
          await claimUnverifiedUsers(
            orm,
            accounts.filter((a) => !a.emailVerified).map((a) => a.id),
          );
          const found = accounts[0]
            ? await ctx.context.internalAdapter.findUserById(accounts[0].id)
            : null;
          const user = found
            ? { ...found, emailVerified: true }
            : await ctx.context.internalAdapter.createUser(
                {
                  email,
                  name: email.split("@")[0],
                  emailVerified: true,
                },
                { method: "email-otp" },
              );
          const session = await ctx.context.internalAdapter.createSession(
            user.id,
          );
          if (!session) throw invalid();
          await setSessionCookie(ctx, { session, user });
          return ctx.json({
            token: session.token,
            user: parseUserOutput(ctx.context.options, user),
          });
        },
      ),
    },
  };
}
