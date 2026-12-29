import { useEffect, useState } from "react";

/**
 * The value the user typed, `delay` milliseconds later.
 *
 * The timer restarts on every change, so a fast typist only triggers one
 * update at the end instead of one per keystroke.
 */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [delay, value]);
  return debounced;
}
