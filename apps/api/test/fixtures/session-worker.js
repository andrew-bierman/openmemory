// Local integration entrypoint only. Production Wrangler configurations never
// reference this module. Fixtures explicitly provision users before real OTP login.

import { env as runtimeEnv } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { handleOpenMemoryAuthRequest } from "../../src/better-auth";
import { authSession, workspaceInvitation } from "../../src/db/schema";
import worker from "../../src/index";

export {
  MemoryExtractionWorkflow,
  MemoryGraph,
  SourceIngestionWorkflow,
} from "../../src/index";

// Never allow synthetic local fixtures to invoke remote AI/Vectorize bindings.
runtimeEnv.AI = undefined;
runtimeEnv.MEMORY_VECTORS = undefined;
const invited = new Set();
const proEmails = new Set();
let allowSignUp = true;
let failEmailDelivery = false;
let r2DeleteFailure = null;
const mailbox = new Map();
const delivery = {
  async send(message) {
    if (failEmailDelivery) {
      throw new Error(
        "Simulated Cloudflare Email Service sender domain unverified",
      );
    }
    const otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
    mailbox.set(message.to, otp);
    return { messageId: `<fixture-${Date.now()}@biermancollective.com>` };
  },
};
export default {
  ...worker,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost", "openmemory.test"].includes(url.hostname))
      return new Response(null, { status: 404 });
    if (url.pathname === "/api/__test/block-share-delete") {
      // A real D1 abort after the owner DO has committed revocation.
      await env.AUTH_DB.prepare(
        "CREATE TABLE IF NOT EXISTS fixture_blocked_share (share_id TEXT PRIMARY KEY)",
      ).run();
      await env.AUTH_DB.prepare(
        "CREATE TRIGGER IF NOT EXISTS fixture_abort_share_delete BEFORE DELETE ON workspace_share_directory WHEN EXISTS (SELECT 1 FROM fixture_blocked_share WHERE share_id=OLD.share_id) BEGIN SELECT RAISE(ABORT, 'fixture_share_delete_failure'); END",
      ).run();
      if (request.method === "DELETE") {
        await env.AUTH_DB.prepare("DELETE FROM fixture_blocked_share").run();
      } else {
        const { shareId } = await request.json();
        await env.AUTH_DB.prepare(
          "INSERT INTO fixture_blocked_share VALUES (?)",
        )
          .bind(shareId)
          .run();
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/__test/share-directory-count") {
      const row = await env.AUTH_DB.prepare(
        "SELECT count(*) AS count FROM workspace_share_directory WHERE owner_user_id=? AND workspace_id=?",
      )
        .bind(url.searchParams.get("owner"), url.searchParams.get("workspace"))
        .first();
      return Response.json(row);
    }
    if (url.pathname === "/api/__test/expire-session") {
      const { token } = await request.json();
      const expired = await drizzle(env.AUTH_DB)
        .update(authSession)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(authSession.token, token))
        .returning({ id: authSession.id });
      return Response.json(
        { expired: expired.length },
        { status: expired.length === 1 ? 200 : 404 },
      );
    }
    if (url.pathname === "/api/__test/expire-invitation") {
      const { invitationId } = await request.json();
      const expired = await drizzle(env.AUTH_DB)
        .update(workspaceInvitation)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(workspaceInvitation.id, invitationId))
        .returning({ id: workspaceInvitation.id });
      return Response.json(
        { expired: expired.length },
        { status: expired.length === 1 ? 200 : 404 },
      );
    }
    if (url.pathname === "/api/__test/otp")
      return Response.json({ otp: mailbox.get(url.searchParams.get("email")) });
    if (url.pathname === "/api/__test/remove-invite") {
      const { email } = await request.json();
      invited.delete(email.trim().toLowerCase());
      allowSignUp = false;
      runtimeEnv.OPENMEMORY_ALLOW_SIGN_UP = "false";
      runtimeEnv.OPENMEMORY_AUTH_ALLOWED_EMAILS = [...invited].join(",");
      return Response.json({ success: true });
    }
    if (url.pathname === "/api/__test/pro-email") {
      const { email, enabled = true } = await request.json();
      const normalizedEmail = email.trim().toLowerCase();
      if (enabled) proEmails.add(normalizedEmail);
      else proEmails.delete(normalizedEmail);
      runtimeEnv.OPENMEMORY_PRO_EMAILS = [...proEmails].join(",");
      return Response.json({ success: true, proEmails: [...proEmails] });
    }
    if (url.pathname === "/api/__test/email-delivery-mode") {
      const { fail = false } = await request.json();
      failEmailDelivery = Boolean(fail);
      return Response.json({ success: true, fail: failEmailDelivery });
    }
    if (url.pathname === "/api/__test/r2-delete-failure") {
      if (request.method === "DELETE") {
        r2DeleteFailure = null;
        return Response.json({ success: true });
      }
      const { prefix, failures = 1 } = await request.json();
      r2DeleteFailure = { prefix, remaining: failures };
      return Response.json({ success: true, prefix, failures });
    }
    if (url.pathname === "/api/__test/r2-list") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [];
      let cursor;
      do {
        const page = await env.MEMORY_EXPORTS.list({
          prefix,
          ...(cursor ? { cursor } : {}),
        });
        keys.push(...page.objects.map((object) => object.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return Response.json({ keys });
    }
    const realExports = env.MEMORY_EXPORTS;
    const memoryExports =
      realExports && r2DeleteFailure
        ? new Proxy(realExports, {
            get(target, property) {
              if (property === "delete") {
                return async (keys) => {
                  const list = Array.isArray(keys) ? keys : [keys];
                  if (
                    r2DeleteFailure &&
                    r2DeleteFailure.remaining > 0 &&
                    list.some((key) => key.startsWith(r2DeleteFailure.prefix))
                  ) {
                    r2DeleteFailure.remaining -= 1;
                    throw new Error("Simulated R2 delete failure");
                  }
                  return target.delete(keys);
                };
              }
              const value = Reflect.get(target, property, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        : realExports;
    const fixtureEnv = {
      ...env,
      MEMORY_EXPORTS: memoryExports,
      EMAIL: delivery,
      EMAIL_FROM: env.EMAIL_FROM ?? "login@biermancollective.com",
      EMAIL_MODE: env.EMAIL_MODE ?? "production",
      AI: undefined,
      MEMORY_VECTORS: undefined,
      BETTER_AUTH_SECRET:
        env.BETTER_AUTH_SECRET ??
        "local-fixture-secret-with-at-least-32-characters",
      OPENMEMORY_ALLOW_SIGN_UP: allowSignUp ? "true" : "false",
      OPENMEMORY_AUTH_ALLOWED_EMAILS: [...invited].join(","),
      OPENMEMORY_PRO_EMAILS:
        proEmails.size > 0
          ? [...proEmails].join(",")
          : (env.OPENMEMORY_PRO_EMAILS ?? ""),
      OPENMEMORY_SUPPORT_REPO:
        env.OPENMEMORY_SUPPORT_REPO ?? "andrew-bierman/openmemory",
    };
    runtimeEnv.BETTER_AUTH_SECRET = fixtureEnv.BETTER_AUTH_SECRET;
    runtimeEnv.OPENMEMORY_ALLOW_SIGN_UP = fixtureEnv.OPENMEMORY_ALLOW_SIGN_UP;
    runtimeEnv.OPENMEMORY_PRO_EMAILS = fixtureEnv.OPENMEMORY_PRO_EMAILS;
    runtimeEnv.OPENMEMORY_SUPPORT_REPO = fixtureEnv.OPENMEMORY_SUPPORT_REPO;
    if (url.pathname !== "/api/__test/session") {
      return worker.fetch(request, fixtureEnv, ctx);
    }
    const { email, name } = await request.json();
    const normalized = email.trim().toLowerCase();
    invited.add(normalized);
    fixtureEnv.OPENMEMORY_AUTH_ALLOWED_EMAILS = [...invited].join(",");
    runtimeEnv.OPENMEMORY_AUTH_ALLOWED_EMAILS =
      fixtureEnv.OPENMEMORY_AUTH_ALLOWED_EMAILS;
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO user (id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,0,?,?)",
    )
      .bind(
        crypto.randomUUID(),
        name,
        normalized,
        Math.floor(Date.now() / 1000),
        Math.floor(Date.now() / 1000),
      )
      .run();
    let otp = "";
    const authEnv = {
      ...fixtureEnv,
      EMAIL: {
        async send(message) {
          otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
          return { messageId: `<fixture-${Date.now()}@biermancollective.com>` };
        },
      },
    };
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    // One address per sign-in (198.18.0.0/15 is reserved for testing): a shared
    // one spends the 10-sends-per-15-minutes IP limit across the whole suite.
    const [high, low] = crypto.getRandomValues(new Uint8Array(2));
    headers.set("cf-connecting-ip", `198.18.${high}.${low}`);
    const send = await handleOpenMemoryAuthRequest(
      authEnv,
      new Request(
        new URL("/api/auth/email-otp/send-verification-otp", request.url),
        {
          method: "POST",
          headers,
          body: JSON.stringify({ email: normalized, type: "sign-in" }),
        },
      ),
    );
    if (!send.ok || !otp)
      return new Response("OTP fixture delivery failed", { status: 500 });
    return handleOpenMemoryAuthRequest(
      authEnv,
      new Request(new URL("/api/auth/sign-in/email-otp", request.url), {
        method: "POST",
        headers,
        body: JSON.stringify({ email: normalized, otp }),
      }),
    );
  },
};
