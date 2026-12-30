import type { Env } from "./env";
import application from "./index";
import { jsonResponse } from "./operational-controls";
import { isWebPageRequest } from "./web-ssr";

export {
  MemoryExtractionWorkflow,
  MemoryGraph,
  SourceIngestionWorkflow,
} from "./index";

type MaintenanceEnv = Env & {
  OPENMEMORY_TRAFFIC_MODE?: string;
  ASSETS: Fetcher;
};

const applicationPath =
  /^\/(?:api|v1|mcp|consent|device|\.well-known)(?:\/|$)|^\/(?:health(?:\/ready)?|login)$/;

const MAINTENANCE_RESPONSE_INIT = {
  status: 503,
  headers: {
    "cache-control": "no-store",
    "retry-after": "300",
  },
} as const;

function extractPathname(url: string): string {
  const schemeEnd = url.indexOf("://");
  if (schemeEnd > 0) {
    const scheme = url.slice(0, schemeEnd);
    if (scheme === "https" || scheme === "http") {
      const pathStart = url.indexOf("/", schemeEnd + 3);
      if (pathStart === -1) return "/";
      let pathEnd = url.length;
      const queryIndex = url.indexOf("?", pathStart);
      if (queryIndex !== -1 && queryIndex < pathEnd) pathEnd = queryIndex;
      const hashIndex = url.indexOf("#", pathStart);
      if (hashIndex !== -1 && hashIndex < pathEnd) pathEnd = hashIndex;
      const rawPath = url.slice(pathStart, pathEnd);
      if (!rawPath.includes("/.") && !rawPath.includes("\\")) {
        let ascii = true;
        for (let i = 0; i < rawPath.length; i += 1) {
          if (rawPath.charCodeAt(i) > 127) {
            ascii = false;
            break;
          }
        }
        if (ascii) return rawPath;
      }
    }
  }
  return new URL(url).pathname;
}

export default {
  fetch(request: Request, env: MaintenanceEnv, ctx: ExecutionContext) {
    if (env.OPENMEMORY_TRAFFIC_MODE !== "open") {
      return jsonResponse({ error: "maintenance" }, MAINTENANCE_RESPONSE_INIT);
    }
    const pathname = extractPathname(request.url);
    // HTML page routes go through the application for per-request SSR.
    return applicationPath.test(pathname) || isWebPageRequest(request, pathname)
      ? application.fetch(request, env, ctx)
      : env.ASSETS.fetch(request);
  },
  queue(batch: MessageBatch<unknown>, env: MaintenanceEnv) {
    if (env.OPENMEMORY_TRAFFIC_MODE === "open")
      return application.queue(batch, env);
    // Emergency backstop only: retries and retention are finite. Pause delivery first.
    batch.retryAll({ delaySeconds: 300 });
  },
  scheduled(
    controller: ScheduledController,
    env: MaintenanceEnv,
    ctx: ExecutionContext,
  ) {
    if (env.OPENMEMORY_TRAFFIC_MODE === "open")
      return application.scheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<MaintenanceEnv>;
