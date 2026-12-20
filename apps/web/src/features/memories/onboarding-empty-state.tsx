import { Button } from "@openmemory/ui";
import { Link } from "@tanstack/react-router";
import { FileText, Github, Plug, Plus } from "lucide-react";
import { useWorkspace, useWorkspaceUi } from "../workspace/workspace-context";

export function OnboardingEmptyState() {
  const { canQueryTenant, loginHref, requiresHostedSignIn } = useWorkspace();
  const { openCapture } = useWorkspaceUi();
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
      <h3 className="text-sm font-semibold text-foreground">
        Start your memory graph
      </h3>
      <p className="max-w-sm text-sm text-muted-foreground">
        Add a memory, ingest a transcript, or connect an MCP client.
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        {requiresHostedSignIn ? (
          <Button asChild className="h-10">
            <a href={loginHref}>
              <Github aria-hidden="true" />
              Sign in with GitHub or email
            </a>
          </Button>
        ) : (
          <>
            {canQueryTenant ? (
              <Button className="h-10" onClick={openCapture} type="button">
                <Plus aria-hidden="true" className="h-4 w-4" />
                Add memory
              </Button>
            ) : null}
            <Button asChild className="h-10" variant="outline">
              <Link resetScroll to="/ingest">
                <FileText aria-hidden="true" />
                Ingest a source
              </Link>
            </Button>
            <Button asChild className="h-10" variant="outline">
              <Link resetScroll to="/connect">
                <Plug aria-hidden="true" />
                Connect an agent
              </Link>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
