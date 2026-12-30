// Minimal test-project declaration for the workerd-only `cloudflare:workers`
// module; `apps/api/tsconfig.json` gets the full types from
// `@cloudflare/workers-types` without conflicting with Node globals in tests.
declare module "cloudflare:workers" {
  export class DurableObject<Env = unknown, Props = unknown> {
    protected ctx: DurableObjectState<Props>;
    protected env: Env;
    constructor(ctx: DurableObjectState<Props>, env: Env);
  }
}

// The queue shapes the ingestion handlers read; also workerd-only.
interface MessageBatch<Body = unknown> {
  readonly queue: string;
  readonly messages: readonly {
    readonly id: string;
    readonly body: Body;
    readonly attempts: number;
    ack(): void;
    retry(options?: { delaySeconds?: number }): void;
  }[];
}
