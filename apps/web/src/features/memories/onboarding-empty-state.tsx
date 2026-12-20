import { Button } from "@openmemory/ui";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useWorkspace, useWorkspaceUi } from "../workspace/workspace-context";

const OUTLINE_LINK_CLASS =
  "inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function OnboardingEmptyState() {
  const { canQueryTenant, loginHref, requiresHostedSignIn, sessionUser } =
    useWorkspace();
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
          <a
            className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            href={loginHref}
          >
            Sign in with GitHub or email
          </a>
        ) : (
          <>
            {canQueryTenant ? (
              <Button onClick={openCapture} type="button">
                <Plus aria-hidden="true" className="h-4 w-4" />
                Add memory
              </Button>
            ) : null}
            <Link className={OUTLINE_LINK_CLASS} resetScroll to="/ingest">
              Open ingest
            </Link>
            <Link className={OUTLINE_LINK_CLASS} resetScroll to="/settings">
              {sessionUser ? "Settings" : "Sign in"}
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
