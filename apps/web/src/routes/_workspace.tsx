import {
  createFileRoute,
  Outlet,
  retainSearchParams,
  useLocation,
} from "@tanstack/react-router";
import { type ReactNode, useCallback, useState } from "react";
import { LandingPage } from "../features/landing/landing-page";
import {
  readVisitorHint,
  type VisitorHint,
} from "../features/landing/visitor-hint";
import { CommandPaletteProvider } from "../features/workspace/command-palette";
import { ShortcutsProvider } from "../features/workspace/shortcuts-provider";
import { SnapshotRestoreProvider } from "../features/history/snapshot-restore";
import {
  LENS_SEARCH_KEY,
  validateLensSearch,
} from "../features/lenses/lens-search";
import {
  SANDBOX_SEARCH_KEY,
  validateSandboxSearch,
} from "../features/sandboxes/sandbox-search";
import { RememberDialog } from "../features/workspace/remember-dialog";
import {
  useWorkspace,
  WorkspaceProvider,
} from "../features/workspace/workspace-context";
import { WorkspaceShell } from "../features/workspace/workspace-shell";
import { MemoryLabProvider } from "../memory-lab-store";

export const Route = createFileRoute("/_workspace")({
  // `?sandbox=<id>` scopes the workspace to a sandbox and `?lens=<id>` reads it
  // through a lens. The middleware carries both across every navigation; set
  // one to `undefined` to return to Main or to all memories.
  validateSearch: (search: Record<string, unknown>) => ({
    ...validateSandboxSearch(search),
    ...validateLensSearch(search),
  }),
  search: {
    middlewares: [retainSearchParams([SANDBOX_SEARCH_KEY, LENS_SEARCH_KEY])],
  },
  loader: () => ({
    visitorHint: readVisitorHint(),
  }),
  component: WorkspaceLayout,
});

/**
 * Signed-out visitors at `/` get the marketing page. The server decides from
 * the session cookie; the browser re-decides once the session query settles.
 */
function useShowLanding(visitorHint: VisitorHint) {
  const isHome = useLocation({
    select: (location) => location.pathname === "/",
  });
  const {
    hasLoadedConnection,
    isSessionFetched,
    requiresHostedSignIn,
    usesLocalTenant,
  } = useWorkspace();
  if (!isHome) {
    return false;
  }
  if (hasLoadedConnection && (usesLocalTenant || isSessionFetched)) {
    return requiresHostedSignIn;
  }
  return visitorHint === "landing";
}

function HomeGate({
  children,
  visitorHint,
}: Readonly<{
  children: ReactNode;
  visitorHint: VisitorHint;
}>) {
  return useShowLanding(visitorHint) ? <LandingPage /> : children;
}

function WorkspaceLayout() {
  const { visitorHint } = Route.useLoaderData();
  const [captureOpen, setCaptureOpen] = useState(false);
  const openCapture = useCallback(() => setCaptureOpen(true), []);
  return (
    <MemoryLabProvider>
      <WorkspaceProvider openCapture={openCapture}>
        <ShortcutsProvider>
          <CommandPaletteProvider>
            <SnapshotRestoreProvider>
              <HomeGate visitorHint={visitorHint}>
                <WorkspaceShell>
                  <Outlet />
                </WorkspaceShell>
                <RememberDialog
                  onOpenChange={setCaptureOpen}
                  open={captureOpen}
                />
              </HomeGate>
            </SnapshotRestoreProvider>
          </CommandPaletteProvider>
        </ShortcutsProvider>
      </WorkspaceProvider>
    </MemoryLabProvider>
  );
}
