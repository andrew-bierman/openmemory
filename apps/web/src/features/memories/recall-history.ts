import { useCallback, useSyncExternalStore } from "react";
import { safeStringStorage } from "../../lib/storage";
import {
  subscribeToStoredKey,
  writeStoredString,
} from "../../lib/stored-value";

export const RECALL_HISTORY_STORAGE_KEY = "openmemory:recallHistory";
export const MAX_RECALL_HISTORY = 6;
const MAX_QUERY_LENGTH = 200;

const EMPTY_HISTORY: readonly string[] = [];

export function parseRecallHistory(raw: string | null): readonly string[] {
  if (!raw) {
    return EMPTY_HISTORY;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return EMPTY_HISTORY;
    }
    const seen = new Set<string>();
    const items: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string") {
        continue;
      }
      const trimmed = entry
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_QUERY_LENGTH);
      if (!trimmed) {
        continue;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push(trimmed);
      if (items.length >= MAX_RECALL_HISTORY) {
        break;
      }
    }
    return items.length > 0 ? items : EMPTY_HISTORY;
  } catch {
    return EMPTY_HISTORY;
  }
}

export function appendRecallHistory(
  current: readonly string[],
  query: string,
): string[] {
  const normalized = query
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
  if (!normalized) {
    return [...current];
  }
  const key = normalized.toLowerCase();
  const next = [normalized];
  for (const item of current) {
    if (item.toLowerCase() !== key) {
      next.push(item);
      if (next.length >= MAX_RECALL_HISTORY) {
        break;
      }
    }
  }
  return next;
}

let cachedRaw: string | null | undefined;
let cachedHistory: readonly string[] = EMPTY_HISTORY;

function readStoredRecallHistory(): readonly string[] {
  const raw = safeStringStorage.getItem(RECALL_HISTORY_STORAGE_KEY);
  if (raw === cachedRaw) {
    return cachedHistory;
  }
  cachedRaw = raw;
  cachedHistory = parseRecallHistory(raw);
  return cachedHistory;
}

const subscribe = (onChange: () => void) =>
  subscribeToStoredKey(RECALL_HISTORY_STORAGE_KEY, onChange);
const getServerSnapshot = () => EMPTY_HISTORY;

/**
 * Hydration-safe persisted list of recent recall queries.
 * Server render and initial hydration share `EMPTY_HISTORY` so SSR never diverges.
 */
export function useRecallHistory() {
  const history = useSyncExternalStore(
    subscribe,
    readStoredRecallHistory,
    getServerSnapshot,
  );
  const record = useCallback((query: string) => {
    const next = appendRecallHistory(readStoredRecallHistory(), query);
    writeStoredString(RECALL_HISTORY_STORAGE_KEY, JSON.stringify(next));
  }, []);
  const clear = useCallback(() => {
    writeStoredString(RECALL_HISTORY_STORAGE_KEY, "[]");
  }, []);
  return { clear, history, record };
}
