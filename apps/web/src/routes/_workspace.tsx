import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { RememberDialog } from "../features/workspace/remember-dialog";
import { WorkspaceProvider } from "../features/workspace/workspace-context";
import { WorkspaceShell } from "../features/workspace/workspace-shell";
import { MemoryLabProvider } from "../memory-lab-store";

export const Route = createFileRoute("/_workspace")({
  component: WorkspaceLayout,
});

function WorkspaceLayout() {
  const [captureOpen, setCaptureOpen] = useState(false);
  const openCapture = useCallback(() => setCaptureOpen(true), []);
  return (
    <MemoryLabProvider>
      <WorkspaceProvider openCapture={openCapture}>
        <WorkspaceShell>
          <Outlet />
        </WorkspaceShell>
        <RememberDialog onOpenChange={setCaptureOpen} open={captureOpen} />
      </WorkspaceProvider>
    </MemoryLabProvider>
  );
}
