# Custom Memory Plugins

OpenMemory plugins let you run your own classifiers, auto-taggers, rankers,
and consolidation logic against your memory graph. A plugin is an HTTPS
endpoint (or a Cloudflare Dynamic Worker) that receives a signed JSON payload
at a hook point and returns a small, bounded JSON suggestion. OpenMemory
validates and clamps every response before it touches your data.

SDK version: `2026-06` (`PLUGIN_SDK_VERSION` in `@openmemory/core`).

## Hooks

| Hook | Runs on | Plugin may return |
| --- | --- | --- |
| `on_remember` | `POST /v1/memories` | `tags` (max 20), `entityIds` (max 20), `category`, flat `metadata` (max 20 keys / 4 KB), `links` to existing memory IDs (max 10) |
| `on_recall` | `POST /v1/search`, `POST /v1/recall` | `scoreAdjustments` (`delta` clamped to `[-0.25, +0.25]`), `annotations` (max 50, 280 chars each) |
| `on_dream` | `POST /v1/plugins/:id/test` today | `operations`: `link_memories`, `merge_duplicate`, `supersede_outdated`, or `distill_procedure`, validated against the same payload rules as Dreaming proposals (max 25) |

Rules that apply to every hook:

- **Fail open.** An error, timeout, redirect, oversized body, or invalid
  response never fails the memory write or recall. The outcome is stored on
  the plugin (`lastStatus`, `lastError`, `failureCount`).
- **Bounded output.** Unknown fields are dropped, bad items are skipped, and
  lists are truncated to the limits above. A response that is not a JSON
  object, or that has the wrong type for a known field, is rejected.
- **Namespaced metadata.** `on_remember` metadata and `category` are stored
  under `metadata.pluginEnrichment.<pluginId>`. Plugins never overwrite your
  own metadata keys, and callers cannot forge that namespace.
- **Hard limits.** Each call has a timeout of at most 3,000 ms, response
  bodies are capped at 64 KB, redirects are refused (`redirect: "manual"`),
  and memory content sent to plugins is truncated to 16,000 characters.

## Request format

OpenMemory sends `POST` with this JSON body:

```json
{
  "sdkVersion": "2026-06",
  "invocationId": "pinv_...",
  "pluginId": "plg_...",
  "hook": "on_remember",
  "dryRun": false,
  "sentAt": "2026-06-01T12:00:00.000Z",
  "data": { "memory": { "content": "...", "tags": [], "entityIds": [], "metadata": {} } }
}
```

Headers:

- `X-OpenMemory-Signature-256: sha256=<hex>`: HMAC-SHA256 of
  `` `${timestamp}.${rawBody}` `` with the plugin's signing secret
- `X-OpenMemory-Timestamp`: Unix seconds
- `X-OpenMemory-Plugin-Id`, `X-OpenMemory-Hook`, `X-OpenMemory-Plugin-Sdk`

`on_recall` sends `{ query, results: [{ id, content, score, ... }] }` and
`on_dream` sends `{ memories: [...] }`.

## A 20-line Cloudflare Worker plugin

```ts
import { verifyPluginSignature } from "@openmemory/core";

export default {
  async fetch(request: Request, env: { OPENMEMORY_PLUGIN_SECRET: string }) {
    const body = await request.text();
    const valid = await verifyPluginSignature(
      body,
      request.headers.get("X-OpenMemory-Timestamp") ?? "",
      env.OPENMEMORY_PLUGIN_SECRET,
      request.headers.get("X-OpenMemory-Signature-256") ?? "",
    );
    if (!valid) return new Response("bad signature", { status: 401 });

    const { hook, data } = JSON.parse(body);
    if (hook !== "on_remember") return Response.json({});
    const text: string = data.memory.content.toLowerCase();
    const tags = ["cloudflare", "durable objects", "rust"].filter((t) => text.includes(t));
    return Response.json({ tags, category: tags.length ? "engineering" : "general" });
  },
};
```

`verifyPluginSignature` compares in constant time and rejects timestamps more
than 300 seconds from now (`toleranceSeconds` option). If you cannot depend on
`@openmemory/core`, compute `HMAC-SHA256(secret, timestamp + "." + body)` and
compare it to the header's hex digest.

## Register and test

```ts
import { createOpenMemoryClient } from "@openmemory/client";

const api = createOpenMemoryClient("https://openmemory.example.com", { token });
const plugin = await api.createPlugin({
  name: "Keyword tagger",
  runtime: "webhook",
  endpointUrl: "https://tagger.example.workers.dev/",
  hooks: ["on_remember"],
  timeoutMs: 1500,
});
// plugin.signingSecret is returned once. Store it as OPENMEMORY_PLUGIN_SECRET.
const result = await api.testPlugin(plugin.id, {
  sample: { content: "Moving tenant state to Durable Objects" },
});
// { ok: true, status: "ok", latencyMs: 84, output: { tags: ["durable objects"], ... } }
```

Listing plugins never returns the secret: you get `hasSigningSecret` and a
four-character `secretHint`. Rotate with
`api.updatePlugin(id, { rotateSigningSecret: true })`. The new secret is
returned once. You can also supply your own `signingSecret` (32+ characters).

Plan limits: Free allows 2 plugins and Pro allows 20. Creating, updating, and
testing a plugin each consume one daily write.

## Webhook URL rules (SSRF protection)

Webhook URLs are checked when you register them and again on every call:

- `https:` only
- no embedded credentials (`user:pass@`), whitespace, control characters, or
  backslashes
- no loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`)
- no private, shared, or link-local ranges (`10/8`, `172.16/12`, `192.168/16`,
  `100.64/10`, `169.254/16` including cloud metadata, `0.0.0.0/8`,
  `fc00::/7`, `fe80::/10`) or IPv4-mapped, NAT64, 6to4, and Teredo forms of
  them
- no internal-only names (`*.local`, `*.internal`, `*.lan`, `*.home.arpa`,
  single-label hosts)

These checks cover literal IP addresses and hostnames. They cannot see what a
public hostname resolves to. On Cloudflare's network, Worker subrequests go to
the public internet and cannot reach private networks. If you self-host on
another runtime, add egress controls there.

For local development only, set `OPENMEMORY_PLUGINS_ALLOW_LOCALHOST=true` to
allow `http://127.0.0.1:PORT` and `http://localhost:PORT`. This never opens
private ranges.

## Cloudflare Dynamic Workers (`dynamic_worker` runtime)

Use the `dynamic_worker` runtime to run plugin code on Cloudflare instead of
an external server. You upload each plugin as a user Worker into a
[Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/)
dispatch namespace, then bind that namespace to the OpenMemory Worker as
`PLUGIN_DISPATCHER`:

```jsonc
// wrangler.jsonc
"dispatch_namespaces": [
  { "binding": "PLUGIN_DISPATCHER", "namespace": "openmemory-plugins" }
]
```

Register the plugin with the script name:

```ts
await api.createPlugin({
  name: "Ranker",
  runtime: "dynamic_worker",
  workerScript: "tenant-ranker",
  hooks: ["on_recall"],
});
```

OpenMemory calls
`env.PLUGIN_DISPATCHER.get(workerScript, {}, { limits: { cpuMs: 50, subRequests: 5 } })`
and sends the same signed request it sends to webhooks, so the Worker example
above runs unchanged. The same timeout, body cap, and output validation apply.

If the binding is not configured, `POST /v1/plugins/:id/test` returns `501`
with `error: "dynamic_worker_dispatcher_unconfigured"`. Live hooks record
`lastStatus: "unconfigured"` and continue without the plugin.

## Storage and isolation

Plugin registrations live in a `memory_plugins` table inside each tenant's
`MemoryGraph` Durable Object SQLite database, next to that tenant's memories.
One tenant cannot see or call another tenant's plugins. Signing secrets are
stored there so OpenMemory can sign requests, and they are never returned
after creation or rotation. Deleting your account removes your plugins along
with your memories.
