import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  removeStoredKeysWithPrefix,
  safeStringStorage,
} from "../../lib/storage";
import {
  subscribeToStoredKey,
  writeStoredString,
} from "../../lib/stored-value";
import { useWorkspace } from "../workspace/workspace-context";

/** Also the unscoped key of earlier builds, which every account shared. */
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

export type RecallHistoryOwner = {
  apiBaseUrl: string;
  /** Signed-in account id, or `null` without a session. */
  userId: string | null;
  /** Tenant of a local server without sign-in, or `null` on a hosted one. */
  localTenantId: string | null;
};

/**
 * Storage key for one identity's recent queries, or `null` when nobody is
 * known yet: recall text is private, so it is never kept without an owner.
 */
export function recallHistoryStorageKey({
  apiBaseUrl,
  localTenantId,
  userId,
}: RecallHistoryOwner): string | null {
  const owner = userId
    ? ["user", userId]
    : localTenantId
      ? ["tenant", localTenantId]
      : null;
  return owner
    ? `${RECALL_HISTORY_STORAGE_KEY}:${JSON.stringify([apiBaseUrl, ...owner])}`
    : null;
}

/** Forgets every identity's recent queries held by this browser. */
export function clearStoredRecallHistory() {
  removeStoredKeysWithPrefix(RECALL_HISTORY_STORAGE_KEY);
}

let cachedRaw: string | null | undefined;
let cachedHistory: readonly string[] = EMPTY_HISTORY;

function readStoredRecallHistory(
  key: string | null,
): readonly string[] {
  const raw = key ? safeStringStorage.getItem(key) : null;
  if (raw === cachedRaw) {
    return cachedHistory;
  }
  cachedRaw = raw;
  cachedHistory = parseRecallHistory(raw);
  return cachedHistory;
}

const getServerSnapshot = () => EMPTY_HISTORY;

/**
 * Hydration-safe persisted list of the current identity's recent recall queries.
 * Server render and initial hydration share `EMPTY_HISTORY` so SSR never diverges.
 */
export function useRecallHistory() {
  const {
    apiBaseUrl,
    isSessionFetched,
    sessionUser,
    tenantId,
    usesLocalTenant,
  } = useWorkspace();
  const key = isSessionFetched
    ? recallHistoryStorageKey({
        apiBaseUrl,
        localTenantId: usesLocalTenant ? tenantId : null,
        userId: sessionUser?.id ?? null,
      })
    : null;
  useEffect(() => {
    // The unscoped list cannot be attributed to an account, so drop it.
    safeStringStorage.removeItem(RECALL_HISTORY_STORAGE_KEY);
  }, []);
  const subscribe = useCallback(
    (onChange: () => void) =>
      key ? subscribeToStoredKey(key, onChange) : () => {},
    [key],
  );
  const getSnapshot = useCallback(() => readStoredRecallHistory(key), [key]);
  const history = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  const record = useCallback(
    (query: string) => {
      if (!key) {
        return;
      }
      const next = appendRecallHistory(readStoredRecallHistory(key), query);
      writeStoredString(key, JSON.stringify(next));
    },
    [key],
  );
  const clear = useCallback(() => {
    if (key) {
      writeStoredString(key, "[]");
    }
  }, [key]);
  return { clear, history, record };
}
