import { createJSONStorage } from "jotai/utils";

type StringStorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

type SyncStorageLike<Value> = {
  getItem: (key: string, initialValue: Value) => Value;
  setItem: (key: string, value: Value) => void;
  removeItem: (key: string) => void;
};

export const safeStringStorage: StringStorageLike = {
  getItem(key: string) {
    if (typeof window === "undefined") {
      return null;
    }
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string) {
    if (typeof window === "undefined") {
      return;
    }
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  },
  removeItem(key: string) {
    if (typeof window === "undefined") {
      return;
    }
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore private-mode errors.
    }
  },
};

export function removeStoredKeysWithPrefix(prefix: string) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(prefix)) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore private-mode errors.
  }
}

export function createSafeJSONStorage<Value>() {
  return createJSONStorage<Value>(() => safeStringStorage);
}

export function createSafeEnumStorage<Value extends string>(
  allowed: readonly Value[],
): SyncStorageLike<Value> {
  const valid = new Set<string>(allowed);
  return {
    getItem(key: string, initialValue: Value) {
      const raw = safeStringStorage.getItem(key);
      if (raw && valid.has(raw)) {
        return raw as Value;
      }
      return initialValue;
    },
    setItem(key: string, value: Value) {
      safeStringStorage.setItem(key, value);
    },
    removeItem(key: string) {
      safeStringStorage.removeItem(key);
    },
  };
}
