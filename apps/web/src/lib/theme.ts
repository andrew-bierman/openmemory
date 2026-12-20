import { useCallback, useEffect, useSyncExternalStore } from "react";
import { safeStringStorage } from "./storage";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

/** Kept in sync with `public/theme-init.js`, which applies it before paint. */
export const THEME_STORAGE_KEY = "openmemory:theme";

const THEME_PREFERENCES: readonly ThemePreference[] = [
  "system",
  "light",
  "dark",
];
const DARK_QUERY = "(prefers-color-scheme: dark)";

const preferenceListeners = new Set<() => void>();

function isThemePreference(value: string | null): value is ThemePreference {
  return (
    value !== null && (THEME_PREFERENCES as readonly string[]).includes(value)
  );
}

function getStoredPreference(): ThemePreference {
  const raw = safeStringStorage.getItem(THEME_STORAGE_KEY);
  return isThemePreference(raw) ? raw : "system";
}

/**
 * `null` means "not read yet" (SSR and the hydration render). Consumers that
 * mutate the document must wait for a real value so they never strip the
 * `.dark` class that `theme-init.js` already applied.
 */
function getServerPreference(): ThemePreference | null {
  return null;
}

function subscribePreference(onChange: () => void) {
  preferenceListeners.add(onChange);
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener("storage", handleStorage);
  return () => {
    preferenceListeners.delete(onChange);
    window.removeEventListener("storage", handleStorage);
  };
}

function writePreference(preference: ThemePreference) {
  safeStringStorage.setItem(THEME_STORAGE_KEY, preference);
  for (const listener of preferenceListeners) {
    listener();
  }
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function getServerSystemTheme(): ResolvedTheme {
  return "light";
}

function subscribeSystemTheme(onChange: () => void) {
  if (typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useThemeState() {
  const storedPreference = useSyncExternalStore(
    subscribePreference,
    getStoredPreference,
    getServerPreference,
  );
  const systemTheme = useSyncExternalStore(
    subscribeSystemTheme,
    getSystemTheme,
    getServerSystemTheme,
  );
  const preference = storedPreference ?? "system";
  const resolvedTheme: ResolvedTheme =
    preference === "system" ? systemTheme : preference;
  return { isResolved: storedPreference !== null, preference, resolvedTheme };
}

export function useTheme() {
  const { preference, resolvedTheme } = useThemeState();

  const setPreference = useCallback((next: ThemePreference) => {
    writePreference(next);
  }, []);

  const toggleTheme = useCallback(() => {
    writePreference(resolvedTheme === "dark" ? "light" : "dark");
  }, [resolvedTheme]);

  return {
    preference,
    resolvedTheme,
    setPreference,
    toggleTheme,
  };
}

/**
 * Mount once at the document root. Keeps `<html class="dark">` in sync with
 * the stored preference after hydration and returns the resolved theme for
 * root-level consumers such as the toaster.
 */
export function useThemeSync(): ResolvedTheme {
  const { isResolved, resolvedTheme } = useThemeState();

  useEffect(() => {
    if (!isResolved) {
      return;
    }
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  }, [isResolved, resolvedTheme]);

  return resolvedTheme;
}
