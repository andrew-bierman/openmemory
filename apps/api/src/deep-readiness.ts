import { emailDeliveryReady } from "./email-delivery";
import type { Env } from "./env";
import { passwordlessReady } from "./passwordless";

export interface DeepReadinessChecks {
  authDb: boolean;
  authSchema: boolean;
  emailDelivery: boolean;
  passwordless: boolean;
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
    const authSchema = REQUIRED_AUTH_TABLES.every((table) =>
      present.has(table),
    );
    return { authDb: true, authSchema };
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
  const durableObjects = Boolean(env.MEMORY_GRAPHS);
  const ok =
    authDb && authSchema && emailDelivery && passwordless && durableObjects;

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
        durableObjects,
      },
    },
  };
}
