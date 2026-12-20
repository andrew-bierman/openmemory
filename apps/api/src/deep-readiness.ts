import { emailDeliveryReady } from "./email-delivery";
import type { Env } from "./env";
import { passwordlessReady, signUpAllowed } from "./passwordless";

export interface DeepReadinessChecks {
  authDb: boolean;
  authSchema: boolean;
  emailDelivery: boolean;
  passwordless: boolean;
  socialAuth: boolean;
  durableObjects: boolean;
}

export interface DeepReadinessResponse {
  ok: boolean;
  service: "openmemory-api";
  checks: DeepReadinessChecks;
}

const REQUIRED_AUTH_TABLES = [
  "user",
  "session",
  "passwordless_otp",
  "send_budget",
  "workspace",
  "workspace_member",
] as const;

async function checkAuthDatabase(
  env: Env,
): Promise<{ authDb: boolean; authSchema: boolean }> {
  if (!env.AUTH_DB) {
    return { authDb: false, authSchema: false };
  }
  try {
    const ping = await env.AUTH_DB.prepare("SELECT 1 AS ok").first<{
      ok: number;
    }>();
    if (ping?.ok !== 1) {
      return { authDb: false, authSchema: false };
    }
  } catch {
    return { authDb: false, authSchema: false };
  }

  try {
    const placeholders = REQUIRED_AUTH_TABLES.map(() => "?").join(", ");
    const rows = await env.AUTH_DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`,
    )
      .bind(...REQUIRED_AUTH_TABLES)
      .all<{ name: string }>();
    const present = new Set((rows.results ?? []).map((row) => row.name));
    if (!REQUIRED_AUTH_TABLES.every((table) => present.has(table))) {
      return { authDb: true, authSchema: false };
    }
    const workspaceColumns = await env.AUTH_DB.prepare(
      "PRAGMA table_info(workspace)",
    ).all<{ name: string }>();
    const hasWorkspacePlan = (workspaceColumns.results ?? []).some(
      (column) => column.name === "plan",
    );
    return { authDb: true, authSchema: hasWorkspacePlan };
  } catch {
    return { authDb: true, authSchema: false };
  }
}

export async function checkDeepReadiness(
  env: Env,
): Promise<{ status: 200 | 503; body: DeepReadinessResponse }> {
  const { authDb, authSchema } = await checkAuthDatabase(env);
  const emailDelivery = emailDeliveryReady(env);
  const passwordless = passwordlessReady(env);
  const hasSocialProvider = Boolean(
    (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) ||
    (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  );
  const socialAuth = Boolean(
    env.AUTH_DB &&
    env.BETTER_AUTH_SECRET &&
    hasSocialProvider &&
    (signUpAllowed(env) ||
      Boolean((env.OPENMEMORY_AUTH_ALLOWED_EMAILS ?? "").trim())),
  );
  const durableObjects = Boolean(env.MEMORY_GRAPHS);
  const authReady = (emailDelivery && passwordless) || socialAuth;
  const ok = authDb && authSchema && authReady && durableObjects;

  return {
    status: ok ? 200 : 503,
    body: {
      ok,
      service: "openmemory-api",
      checks: {
        authDb,
        authSchema,
        emailDelivery,
        passwordless,
        socialAuth,
        durableObjects,
      },
    },
  };
}
