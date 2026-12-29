import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildWebPageCsp } from "../apps/api/src/web-csp";

// Smoke-renders the built TanStack Start server for key routes (the Worker
// serves these per request), then writes the static asset `_headers`.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const webServerPath = join(repoRoot, "apps/web/dist/server/server.js");
const clientDir = join(repoRoot, "apps/web/dist/client");

type WebServer = {
  fetch(request: Request): Promise<Response>;
};

const webServerModule = (await import(pathToFileURL(webServerPath).href)) as {
  default: WebServer | undefined;
};
const server = webServerModule.default;
if (!server || typeof server.fetch !== "function") {
  throw new Error(
    "apps/web/dist/server/server.js is a placeholder; run the web build first.",
  );
}

// Signed-out visitors get the landing page at `/`; a session cookie gets the
// workspace shell.
const SESSION_COOKIE = "better-auth.session_token=ssr-smoke";
const ROUTES: Array<{ cookie?: string; path: string; expected: string[] }> = [
  {
    path: "/",
    expected: ["landing-page", "Continue with GitHub", "/theme-init.js"],
  },
  {
    cookie: SESSION_COOKIE,
    path: "/",
    expected: ["Memories", "Operations", "/theme-init.js"],
  },
  { path: "/brain", expected: ["Brain"] },
  { path: "/settings", expected: ["Settings", "admin-grid"] },
  { path: "/connect", expected: ["MCP Setup", "Server URL"] },
];

for (const route of ROUTES) {
  const response = await server.fetch(
    new Request(`https://openmemory.local${route.path}`, {
      headers: {
        accept: "text/html",
        ...(route.cookie ? { cookie: route.cookie } : {}),
      },
    }),
  );
  if (!response.ok) {
    throw new Error(
      `SSR ${route.path} failed: ${response.status} ${response.statusText}`,
    );
  }
  const html = await response.text();
  for (const expected of ["OpenMemory", "/assets/", ...route.expected]) {
    if (!html.includes(expected)) {
      throw new Error(
        `SSR ${route.path} is missing expected content: ${expected}`,
      );
    }
  }
  for (const forbidden of ["127.0.0.1", "localhost:"]) {
    if (html.includes(forbidden)) {
      throw new Error(
        `SSR ${route.path} must not embed loopback URL "${forbidden}".`,
      );
    }
  }
}

const assetCsp = await buildWebPageCsp("");
const ASSET_SECURITY_HEADERS = `/*
  Content-Security-Policy: ${assetCsp}
  X-Frame-Options: DENY
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`;

await mkdir(clientDir, { recursive: true });
// A static index.html would be served for `/` ahead of the Worker's SSR.
await rm(join(clientDir, "index.html"), { force: true });
await writeFile(join(clientDir, "_headers"), ASSET_SECURITY_HEADERS);

console.log(
  `SSR smoke-rendered ${ROUTES.map((route) => route.path).join(", ")}; wrote _headers.`,
);
