import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

/**
 * Switches the workspace to a sandbox (or Main with `null`) on the current
 * route. The layout's search middleware keeps the choice on later links.
 */
export function useSwitchSandbox() {
  const navigate = useNavigate();
  return useCallback(
    (sandboxId: string | null) => {
      void navigate({
        resetScroll: true,
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          sandbox: sandboxId ?? undefined,
        }),
        to: ".",
      });
    },
    [navigate],
  );
}
