// Render-blocking dark-mode initializer. Loaded from <head> before first paint
// so the stored theme applies without a light flash. Kept in sync with
// THEME_STORAGE_KEY in src/lib/theme.ts.
(function () {
  try {
    const stored = window.localStorage.getItem("openmemory:theme");
    const dark =
      stored === "dark" ||
      ((!stored || stored === "system") &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch {
    // Storage or matchMedia unavailable; fall back to the light theme.
  }
})();
