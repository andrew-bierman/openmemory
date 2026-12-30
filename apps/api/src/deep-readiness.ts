import { and, count, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { workspace } from "./db/schema";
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

// SQLite's own catalog, declared here (not in db/schema.ts) so it never reaches
// a migration; it only lets the readiness probe use typed queries.
const sqliteMaster = sqliteTable("sqlite_master", {
  type: text("type"),
  name: text("name"),
});

async function checkAuthDatabase(
  env: Env,
): Promise<{ authDb: boolean; authSchema: boolean }> {
  if (!env.AUTH_DB) {
    return { authDb: false, authSchema: false };
  }
  const orm = drizzle(env.AUTH_DB);
  const [pingResult, tablesResult, planColumnResult] = await Promise.allSettled(
    [
      // Reaching the catalog proves the database answers queries.
      orm.select({ ok: count() }).from(sqliteMaster),
      orm
        .select({ name: sqliteMaster.name })
        .from(sqliteMaster)
        .where(
          and(
            eq(sqliteMaster.type, "table"),
            inArray(sqliteMaster.name, [...REQUIRED_AUTH_TABLES]),
          ),
        ),
      // Selecting the column fails when the plan migration has not been applied.
      // It must be table-qualified: SQLite reads an unknown double-quoted
      // identifier as a string literal, which would make the probe always pass.
      orm
        .select({ plan: sql`${workspace}.${sql.identifier("plan")}` })
        .from(workspace)
        .limit(1),
    ],
  );
  if (pingResult.status !== "fulfilled" || pingResult.value.length !== 1) {
    return { authDb: false, authSchema: false };
  }
  if (
    tablesResult.status !== "fulfilled" ||
    planColumnResult.status !== "fulfilled"
  ) {
    return { authDb: true, authSchema: false };
  }
  const present = new Set(tablesResult.value.map((row) => row.name));
  if (!REQUIRED_AUTH_TABLES.every((table) => present.has(table))) {
    return { authDb: true, authSchema: false };
  }
  return { authDb: true, authSchema: true };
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
