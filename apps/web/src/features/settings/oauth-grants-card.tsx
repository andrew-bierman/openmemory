import { Badge, Button, Card, CardContent, CardHeader } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { CONTEXT_PRE_CLASS } from "../memories/recall-model";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import { EMPTY_OAUTH_CONNECTIONS } from "../workspace/query-keys";
import {
  useOAuthConnectionsQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useSessionLoadState } from "../workspace/use-load-state";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

export function OAuthGrantsCard() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateOAuth } = useWorkspaceInvalidation();
  const connectionsQuery = useOAuthConnectionsQuery();
  const connections = connectionsQuery.data ?? EMPTY_OAUTH_CONNECTIONS;
  const state = useSessionLoadState()(connectionsQuery);
  const revoke = useMutation({
    mutationFn: api.revokeOAuthConnection,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateOAuth,
  });

  return (
    <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
      <CardHeader className="flex-row items-center justify-between gap-3 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            MCP client access
          </h2>
          <Badge variant="secondary">
            <PendingValue className="w-3" state={state}>
              {connections.length}
            </PendingValue>
          </Badge>
        </div>
        <KeyRound
          aria-hidden="true"
          className="h-4 w-4 text-muted-foreground"
        />
      </CardHeader>
      <CardContent>
        {state === "loading" ? (
          <PendingBlock className="h-9" label="Loading authorized clients" />
        ) : connections.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            {state === "error"
              ? "Authorized clients are unavailable."
              : "No authorized clients."}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {connections.map((connection) => (
              <article
                className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5 sm:flex-row sm:items-center sm:justify-between"
                key={connection.clientId}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full bg-emerald-500"
                    />
                    <Badge>{connection.name}</Badge>
                    {connection.scopes.map((scope) => (
                      <Badge key={scope} variant="outline">
                        {scope}
                      </Badge>
                    ))}
                  </div>
                  <pre className={CONTEXT_PRE_CLASS}>{connection.clientId}</pre>
                </div>
                <Button
                  className="w-fit shrink-0"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(connection.clientId)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Revoke
                </Button>
              </article>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
