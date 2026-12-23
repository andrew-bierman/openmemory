// Local integration entrypoint only. Production Wrangler configurations never
// reference this module. It runs the real Worker with in-memory AI/Vectorize
// fakes, which live in this isolate because only request handling (never the
// Durable Object) calls those bindings.
import worker, { MemoryGraph } from "../../src/index";
import { createFakeSemanticProviders } from "../support/fake-semantic-providers";

export { MemoryGraph };

const providers = createFakeSemanticProviders();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return new Response(null, { status: 404 });
    if (url.pathname === "/api/__test/providers") {
      Object.assign(providers.modes, await request.json());
      return Response.json(providers.modes);
    }
    return worker.fetch(
      request,
      { ...env, AI: providers.AI, MEMORY_VECTORS: providers.MEMORY_VECTORS },
      ctx,
    );
  },
};
