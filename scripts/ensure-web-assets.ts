import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The Worker bundles `apps/web/dist/server/server.js` (wrangler alias
// `openmemory-web-ssr`) and serves `apps/web/dist/client` as static assets.
// When the web app has not been built yet, write a stub SSR module (the
// Worker then falls back to static assets) and a placeholder shell so
// `apps/api` can still build, test, and run on its own.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const assetsDir = join(repoRoot, "apps/web/dist/client");
const serverPath = join(repoRoot, "apps/web/dist/server/server.js");

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

if (!(await exists(serverPath))) {
  await mkdir(dirname(serverPath), { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  await writeFile(
    serverPath,
    "// Placeholder written by scripts/ensure-web-assets.ts; run the web build for SSR.\nexport default undefined;\n",
  );
  // Only written alongside the stub: a real SSR build must not have a static
  // index.html, because the assets layer would serve it for `/` before SSR.
  await writeFile(
    join(assetsDir, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory</title>
</head>
<body>
  <p>Run <code>bun run dev:web</code> for the TanStack dashboard.</p>
</body>
</html>
`,
  );
}
