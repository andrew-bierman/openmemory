import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/** `false` during SSR and hydration, `true` on every later client render. */
export function useIsClient() {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}
