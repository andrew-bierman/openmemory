import type { Env } from "./env";

/** Entries are per isolate. 256 vectors of 384 doubles are under 1 MB. */
export const QUERY_EMBEDDING_CACHE_MAX = 256;
/** Counted from the embedding call; reads do not extend it. */
export const QUERY_EMBEDDING_CACHE_TTL_MS = 10 * 60_000;

type Entry = { values: number[]; expiresAt: number };

// Keyed by the AI binding, so two bindings never answer for each other.
const caches = new WeakMap<object, Map<string, Entry>>();

/**
 * Embeds a recall query, reusing the vector when the same tenant asked the same
 * text recently. An embedding depends only on the model and the text, so graph
 * changes never make an entry stale; matches are still queried every time.
 *
 * The tenant is part of the key so response times cannot reveal what another
 * tenant searched for. Only finished vectors are stored: a Worker may not await
 * a promise that belongs to another request.
 */
export async function embedQuery(
  env: Env,
  tenantId: string,
  text: string,
  embed: (env: Env, text: string) => Promise<number[] | undefined>,
): Promise<number[] | undefined> {
  if (!env.AI) return undefined;
  let cache = caches.get(env.AI);
  if (!cache) {
    cache = new Map();
    caches.set(env.AI, cache);
  }

  const key = JSON.stringify([env.EMBEDDING_MODEL, tenantId, text]);
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    if (cached.expiresAt > Date.now()) {
      // Reinsert, so the first key is always the least recently used.
      cache.set(key, cached);
      return cached.values;
    }
  }

  const values = await embed(env, text);
  if (!Array.isArray(values) || values.length === 0) return values;
  // A concurrent miss may have stored this key already; replacing it must not
  // evict another entry.
  cache.delete(key);
  if (cache.size >= QUERY_EMBEDDING_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, {
    values,
    expiresAt: Date.now() + QUERY_EMBEDDING_CACHE_TTL_MS,
  });
  return values;
}
