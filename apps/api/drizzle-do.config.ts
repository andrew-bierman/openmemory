import { defineConfig } from "drizzle-kit";

// Per-tenant Durable Object SQLite schema. Output must stay out of
// ./drizzle, which is the D1 migrations_dir wrangler applies to the auth D1.
export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  out: "./drizzle-do",
  schema: "./src/db/do-schema.ts",
});
