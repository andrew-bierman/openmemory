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
| `on_remember` | `POST /v1/memories`, `POST /v1/ingest`, MCP `remember` | `tags` (max 20), `entityIds` (max 20), `category`, flat `metadata` (max 20 keys / 4 KB), `links` to existing memory IDs (max 10) |
| `on_recall` | `POST /v1/search`, `POST /v1/recall`, `POST /v1/context`, MCP `recall` tool and `context` prompt | `scoreAdjustments` (`delta` clamped to `[-0.25, +0.25]`), `annotations` (max 50, 280 chars each) |
| `on_dream` | `POST /v1/plugins/:id/test` today | `operations`: `link_memories`, `merge_duplicate`, `supersede_outdated`, or `distill_procedure`, validated against the same payload rules as Dreaming proposals (max 25) |

Hooks run in the shared write and search paths (`createAndIndexMemory` and
`searchMemories`), so every route above gets the same behavior. Bulk source
ingestion (`POST /v1/sources`, conversation import), `PATCH /v1/memories/:id`,
and graph restore do not run `on_remember`.

Rules that apply to every hook:

- **Fail open.** An error, timeout, redirect, oversized body, or invalid
  response never fails the memory write or recall. The outcome is stored on
  the plugin (`lastStatus`, `lastError`, `failureCount`).
- **Bounded output.** Unknown fields are dropped, bad items are skipped, and
  lists are truncated to the limits above. A response that is not a JSON
  object, or that has the wrong type for a known field, is rejected.
- **Namespaced metadata.** `on_remember` metadata and `category` are stored
  under `metadata.pluginEnrichment.<pluginId>`. Plugins never overwrite your
  own metadata keys. Every write path (`/v1/memories`, `/v1/ingest`, MCP
  `remember`, `PATCH /v1/memories/:id`, and source ingestion) strips a
  caller-supplied `metadata.pluginEnrichment`, so callers cannot forge it.
- **Never breaks a write.** Plugin tags and entity IDs only fill the
  headroom left under the 50-item caps (deterministic extraction fills
  after them), and tags are measured in the same UTF-16 units as
  `CreateMemorySchema`. If enriched input would still fail validation, the
  plugin output is dropped and the write proceeds without it.
- **Checks before third parties.** The content-length limit and a read-only
  quota check (active memories and daily writes) run before any plugin is
  called, so a rejected write never reaches a plugin.
- **Plan limits after a downgrade.** Only the oldest `maxPlugins` enabled
  plugins (by creation time) run. Extra registrations are kept but skipped.
- **Circuit breaker.** A success resets `failureCount` to 0. When a plugin
  fails more than 10 times in a row, OpenMemory disables it
  (`enabled: false`, `lastError` starts with `circuit_open:`). Fix the
  endpoint, then re-enable it with `PATCH /v1/plugins/:id` and
  `{"enabled": true}`, which also resets `failureCount`.
- **No extra cost without plugins.** Each Worker isolate remembers for 30
  seconds that a tenant has no active plugins for a hook, so writes and
  searches skip the plugin lookup. Creating, updating, or deleting a plugin
  clears that cache in the isolate that handled the request; other isolates
  pick up the change within 30 seconds.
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

- `https:` only, on the default port 443 or on 8443
- no embedded credentials (`user:pass@`), whitespace, control characters, or
  backslashes
- no loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`)
- no private, shared, or link-local ranges (`10/8`, `172.16/12`, `192.168/16`,
  `100.64/10`, `169.254/16` including cloud metadata, `0.0.0.0/8`,
  `fc00::/7`, `fe80::/10`) or IPv4-mapped, NAT64, 6to4, and Teredo forms of
  them
- no SIIT IPv4-translated addresses (`::ffff:0:a.b.c.d`) and no local-use
  NAT64 (`64:ff9b:1::/48`)
- no internal-only names (`*.local`, `*.internal`, `*.lan`, `*.home.arpa`,
  single-label hosts)

These checks cover literal IP addresses and hostnames. They cannot see what a
public hostname resolves to. On Cloudflare's network, Worker subrequests go to
the public internet and cannot reach private networks. If you self-host on
another runtime, add egress controls there.

For local development only, set `OPENMEMORY_PLUGINS_ALLOW_LOCALHOST=true` to
allow `http://127.0.0.1:PORT` and `http://localhost:PORT`, and to lift the
port restriction. This never opens private ranges.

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

Script names are scoped to your tenant. `GET /v1/plugins` returns a
`workerScriptPrefix` such as `omp-1a2b3c4d5e6f7a8b-`, derived from your
tenant ID. Upload the Worker to the namespace as `<workerScriptPrefix><name>`
and register only `<name>`: 1-40 lowercase letters, digits, `-`, or `_`.

```ts
const { workerScriptPrefix } = await api.listPlugins();
// Upload the Worker as `${workerScriptPrefix}ranker`, then:
await api.createPlugin({
  name: "Ranker",
  runtime: "dynamic_worker",
  workerScript: "ranker",
  hooks: ["on_recall"],
});
```

OpenMemory calls
`env.PLUGIN_DISPATCHER.get(workerScriptPrefix + workerScript, {}, { limits: { cpuMs: 50, subRequests: 5 } })`.
Because the prefix comes from the authenticated tenant, a tenant cannot
invoke a script that belongs to another tenant. The stored name is checked
again on every call. OpenMemory sends the same signed request it sends to
webhooks, so the Worker example above runs unchanged. The same timeout, body cap, and output validation apply.

If the binding is not configured, `POST /v1/plugins/:id/test` returns `501`
with `error: "dynamic_worker_dispatcher_unconfigured"`. Live hooks record
`lastStatus: "unconfigured"` and continue without the plugin.

## Storage and isolation

Plugin registrations live in a `memory_plugins` table inside each tenant's
`MemoryGraph` Durable Object SQLite database, next to that tenant's memories.
One tenant cannot see or call another tenant's plugins. Signing secrets are
stored there so OpenMemory can sign requests, and they are never returned
after creation or rotation. Purging your data (`DELETE /v1/tenant`) or
deleting your account removes your plugins and their secrets along with your
memories. Restoring a graph export keeps existing plugin registrations.

## Snapshots, restore, and sandboxes

- Snapshots (`POST /v1/snapshots` and automatic safety snapshots) record each
  plugin's registration: `id`, `name`, `description`, `runtime`,
  `endpointUrl` or `workerScript`, `hooks`, `enabled`, `timeoutMs`,
  `createdAt`, and `updatedAt`. Signing secrets are never stored.
- A replace restore of a snapshot (`POST /v1/snapshots/:id/restore`) sets
  plugins that still exist back to their snapshot config and enabled state and
  keeps their current secret. Plugins registered after the snapshot are
  disabled, not deleted, with `lastError: "disabled_by_restore:<snapshot-id>"`.
  Plugins deleted since the snapshot are not recreated and are listed in
  `pluginsNotRestored`. The safety snapshot taken before the restore makes it
  undoable. See [Snapshots and Sandboxes](snapshots-and-sandboxes.md).
- Plain graph export and import (`POST /v1/exports`, `POST /v1/imports`), merge
  restores, and sandbox promote move memory data only and leave plugins
  untouched.
- Plugin routes are not available inside a sandbox. Requests with
  `x-openmemory-sandbox` get `409 sandbox_not_supported`, and plugin hooks do
  not run for sandbox writes.
