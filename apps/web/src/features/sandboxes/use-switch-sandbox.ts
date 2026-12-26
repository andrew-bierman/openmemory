import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

/**
 * Switches the workspace to a sandbox (or Main with `null`) on the current
 * route. The layout's search middleware keeps the choice on later links. Each
 * graph has its own lenses, so the active one is left behind.
 */
export function useSwitchSandbox() {
  const navigate = useNavigate();
  return useCallback(
    (sandboxId: string | null) => {
      void navigate({
        resetScroll: true,
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          lens: undefined,
          sandbox: sandboxId ?? undefined,
        }),
        to: ".",
      });
    },
    [navigate],
  );
}
