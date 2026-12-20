import { useCallback, useSyncExternalStore } from "react";
import { safeStringStorage } from "./storage";

const listenersByKey = new Map<string, Set<() => void>>();

function notify(key: string) {
  for (const listener of listenersByKey.get(key) ?? []) {
    listener();
  }
}

export function subscribeToStoredKey(key: string, onChange: () => void) {
  const listeners = listenersByKey.get(key) ?? new Set<() => void>();
  listeners.add(onChange);
  listenersByKey.set(key, listeners);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === key) {
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function writeStoredString(key: string, value: string) {
  safeStringStorage.setItem(key, value);
  notify(key);
}

const getServerSnapshot = () => null;

/**
 * Reads a `localStorage` string through `useSyncExternalStore`, so the server
 * render and the hydration pass both see `null` ("not loaded yet") and the
 * browser value arrives on the next commit without an effect-driven mirror.
 */
export function useStoredString(
  key: string,
  readSnapshot: (stored: string | null) => string,
): readonly [string | null, (value: string) => void] {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeToStoredKey(key, onChange),
    [key],
  );
  const getSnapshot = useCallback(
    () => readSnapshot(safeStringStorage.getItem(key)),
    [key, readSnapshot],
  );
  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setValue = useCallback(
    (next: string) => writeStoredString(key, next),
    [key],
  );
  return [value, setValue] as const;
}
