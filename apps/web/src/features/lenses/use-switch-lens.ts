import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

/**
 * Reads the workspace through a lens (or all memories with `null`) on the
 * current route. The layout's search middleware keeps the choice.
 */
export function useSwitchLens() {
  const navigate = useNavigate();
  return useCallback(
    (lensId: string | null) => {
      void navigate({
        resetScroll: false,
        search: (previous: Record<string, unknown>) => ({
          ...previous,
          lens: lensId ?? undefined,
        }),
        to: ".",
      });
    },
    [navigate],
  );
}
