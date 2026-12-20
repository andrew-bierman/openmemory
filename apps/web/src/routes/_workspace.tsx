import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { type ReactNode, useCallback, useState } from "react";
import { LandingPage } from "../features/landing/landing-page";
import {
  readPageOrigin,
  readVisitorHint,
  type VisitorHint,
} from "../features/landing/visitor-hint";
import { RememberDialog } from "../features/workspace/remember-dialog";
import {
  useWorkspace,
  WorkspaceProvider,
} from "../features/workspace/workspace-context";
import { WorkspaceShell } from "../features/workspace/workspace-shell";
import { MemoryLabProvider } from "../memory-lab-store";

export const Route = createFileRoute("/_workspace")({
  loader: () => ({
    origin: readPageOrigin(),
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
  origin,
  visitorHint,
}: Readonly<{
  children: ReactNode;
  origin: string;
  visitorHint: VisitorHint;
}>) {
  return useShowLanding(visitorHint) ? (
    <LandingPage origin={origin} />
  ) : (
    children
  );
}

function WorkspaceLayout() {
  const { origin, visitorHint } = Route.useLoaderData();
  const [captureOpen, setCaptureOpen] = useState(false);
  const openCapture = useCallback(() => setCaptureOpen(true), []);
  return (
    <MemoryLabProvider>
      <WorkspaceProvider openCapture={openCapture}>
        <HomeGate origin={origin} visitorHint={visitorHint}>
          <WorkspaceShell>
            <Outlet />
          </WorkspaceShell>
          <RememberDialog onOpenChange={setCaptureOpen} open={captureOpen} />
        </HomeGate>
      </WorkspaceProvider>
    </MemoryLabProvider>
  );
}
