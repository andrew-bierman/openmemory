// Deterministic in-memory Workers AI and Vectorize stand-ins, shared by the
// unit tests and the local semantic Worker fixture. Never reaches a provider.
// Unlike hosted Vectorize, mutations are visible immediately and calls accept
// any number of ids, so this does not cover eventual consistency or id limits.
type Metadata = Record<string, unknown>;
type StoredVector = { id: string; values: number[]; metadata: Metadata };

export type ProviderMode = "ok" | "fail";

/** Text no response may ever contain when a provider call fails. */
export const PROVIDER_ERROR_TEXT = "private-provider-diagnostics";

// Each concept is one embedding dimension, so texts that share a concept but no
// words match with score 1 and unrelated texts match with score 0.
const CONCEPTS = [/espresso|caffeine/i, /bicycle|two-wheeled/i];

function embedText(text: string) {
  const values = CONCEPTS.map((concept) => (concept.test(text) ? 1 : 0));
  return [...values, values.includes(1) ? 0 : 1];
}

function cosine(left: number[], right: number[]) {
  const dot = left.reduce((sum, value, i) => sum + value * (right[i] ?? 0), 0);
  return dot / (Math.hypot(...left) * Math.hypot(...right));
}

export function createFakeSemanticProviders() {
  const modes: { ai: ProviderMode; vectorize: ProviderMode } = {
    ai: "ok",
    vectorize: "ok",
  };
  const vectors = new Map<string, StoredVector>();
  const assertAvailable = (provider: keyof typeof modes) => {
    if (modes[provider] === "fail") {
      throw new Error(`${provider} unavailable: ${PROVIDER_ERROR_TEXT}`);
    }
  };

  return {
    modes,
    vectors,
    AI: {
      run: async (_model: string, input: { text: string | string[] }) => {
        assertAvailable("ai");
        return { data: [input.text].flat().map(embedText) };
      },
    },
    MEMORY_VECTORS: {
      upsert: async (rows: StoredVector[]) => {
        assertAvailable("vectorize");
        for (const row of rows) vectors.set(row.id, row);
      },
      deleteByIds: async (ids: string[]) => {
        assertAvailable("vectorize");
        return { count: ids.filter((id) => vectors.delete(id)).length };
      },
      getByIds: async (ids: string[]) => {
        assertAvailable("vectorize");
        return ids.flatMap((id) => vectors.get(id) ?? []);
      },
      query: async (
        embedding: number[],
        options: { topK: number; filter: Metadata },
      ) => {
        assertAvailable("vectorize");
        const matches = [...vectors.values()]
          .filter(({ metadata }) =>
            Object.entries(options.filter).every(
              ([key, value]) => metadata[key] === value,
            ),
          )
          .map(({ id, values, metadata }) => ({
            id,
            metadata,
            score: cosine(embedding, values),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, options.topK);
        return { matches };
      },
    },
  };
}
