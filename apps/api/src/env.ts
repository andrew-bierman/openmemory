import type {
  Ai,
  D1Database,
  Queue,
  R2Bucket,
  VectorizeIndex,
} from "@cloudflare/workers-types";
import type { EmailSender } from "./email-delivery";
import type { MemoryExtractionMessage } from "./extraction-worker";
import type { MemoryGraph } from "./memory-graph";
import type { IngestionQueueMessage } from "./source-ingestion";

export type Env = {
  MEMORY_GRAPHS: MemoryGraphNamespace;
  /** Static web assets (hashed JS/CSS, icons) built by `apps/web`. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  AUTH_DB?: D1Database;
  OPENMEMORY_AUTH_ALLOWED_EMAILS?: string;
  OPENMEMORY_ALLOW_SIGN_UP?: string;
  OPENMEMORY_PRO_EMAILS?: string;
  /** Cloudflare Access team name or `<team>.cloudflareaccess.com`. */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access application audience (AUD) tag for the operator app. */
  CF_ACCESS_AUD?: string;
  /** Comma-separated operator email allowlist; required for Access auth. */
  OPENMEMORY_OPERATOR_EMAILS?: string;
  /** Break-glass operator secret (>= 24 chars); shorter values are ignored. */
  OPENMEMORY_OPERATOR_SECRET?: string;
  OPENMEMORY_SUPPORT_REPO?: string;
  OPENMEMORY_LOCAL_PLAN?: string;
  OPENMEMORY_DAILY_OTP_EMAIL_CAP?: string;
  OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP?: string;
  EMAIL?: EmailSender;
  EMAIL_FROM?: string;
  EMAIL_MODE?: "staging" | "production";
  EMAIL_RUN_ID?: string;
  EMAIL_RUN_EXPIRES_AT?: string;
  SEND_BUDGET_DB?: D1Database;
  MEMORY_VECTORS?: VectorizeIndex;
  AI?: Ai;
  MEMORY_EXPORTS?: R2Bucket;
  OPENMEMORY_ANALYTICS?: AnalyticsEngineBinding;
  MEMORY_EXTRACTION_QUEUE_NAME?: string;
  SOURCE_INGESTION_QUEUE_NAME?: string;
  MEMORY_EXTRACTION_QUEUE?: Queue<MemoryExtractionMessage>;
  MEMORY_EXTRACTION_WORKFLOW?: WorkflowBinding<MemoryExtractionMessage>;
  SOURCE_INGESTION_QUEUE?: Queue<IngestionQueueMessage>;
  SOURCE_INGESTION_WORKFLOW?: WorkflowBinding<IngestionQueueMessage>;
  EMBEDDING_MODEL: string;
  OPENMEMORY_RERANK_MODEL?: string;
  OPENMEMORY_RERANK_TIMEOUT_MS?: string;
  OPENMEMORY_API_TOKEN?: string;
  OPENMEMORY_RATE_LIMIT_ENABLED?: string;
  OPENMEMORY_RATE_LIMIT_PER_MINUTE?: string;
  OPENMEMORY_BASE_URL?: string;
  OPENMEMORY_CORS_ALLOWED_ORIGINS?: string;
  OPENMEMORY_ALERT_WEBHOOK_URL?: string;
  OPENMEMORY_ALERT_WEBHOOK_TOKEN?: string;
  OPENMEMORY_ALERT_EMAIL_ENDPOINT?: string;
  OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Workers for Platforms dispatch namespace used by `dynamic_worker`
   * plugins. Optional: without it those plugins report
   * `dynamic_worker_dispatcher_unconfigured`.
   */
  PLUGIN_DISPATCHER?: PluginDispatchNamespace;
  /** Local development only: lets plugin webhooks target loopback hosts. */
  OPENMEMORY_PLUGINS_ALLOW_LOCALHOST?: string;
};

export type PluginDispatchNamespace = {
  get(
    name: string,
    args?: Record<string, unknown>,
    options?: { limits?: { cpuMs?: number; subRequests?: number } },
  ): { fetch(request: Request): Promise<Response> };
};

type MemoryGraphNamespace = {
  idFromName(name: string): MemoryGraphId;
  get(id: MemoryGraphId): MemoryGraph;
};

type MemoryGraphId = unknown;

type AnalyticsEngineBinding = {
  writeDataPoint(event?: {
    blobs?: Array<ArrayBuffer | string | null>;
    doubles?: number[];
    indexes?: Array<ArrayBuffer | string | null>;
  }): void;
};

type WorkflowBinding<T> = {
  create(options?: {
    id?: string;
    params?: T;
    retention?: {
      successRetention?: string;
      errorRetention?: string;
    };
  }): Promise<unknown>;
};
