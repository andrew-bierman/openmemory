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

export default {
  fetch(request: Request, env: MaintenanceEnv, ctx: ExecutionContext) {
    if (env.OPENMEMORY_TRAFFIC_MODE !== "open") {
      return jsonResponse(
        { error: "maintenance" },
        {
          status: 503,
          headers: {
            "cache-control": "no-store",
            "retry-after": "300",
          },
        },
      );
    }
    const { pathname } = new URL(request.url);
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
