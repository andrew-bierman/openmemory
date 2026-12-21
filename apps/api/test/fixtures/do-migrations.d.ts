// drizzle-kit emits migrations.js without types; the SQL imports resolve via
// the wrangler `rules` in wrangler.do-equivalence.jsonc.
declare module "*/drizzle-do/migrations.js" {
  const bundle: import("../../src/db/do-adoption").DoMigrationBundle;
  export default bundle;
}
