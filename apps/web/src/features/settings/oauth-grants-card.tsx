import type { OAuthConnection } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { CONTEXT_PRE_CLASS } from "../memories/recall-model";
import { CopyTextButton } from "../workspace/copy-text-button";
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
import { filterOAuthConnections } from "./settings-model";

const OAuthGrantRow = memo(function OAuthGrantRow({
  connection,
  isRevoking,
  isRevokingThis,
  onRevoke,
}: Readonly<{
  connection: OAuthConnection;
  isRevoking: boolean;
  isRevokingThis: boolean;
  onRevoke: (clientId: string) => void;
}>) {
  return (
    <article className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5 sm:flex-row sm:items-center sm:justify-between">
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
      <div className="flex shrink-0 items-center gap-1.5">
        <CopyTextButton
          label={`Copy client ID for ${connection.name}`}
          text={connection.clientId}
        />
        <Button
          className="w-fit shrink-0"
          disabled={isRevoking}
          onClick={() => onRevoke(connection.clientId)}
          size="sm"
          type="button"
          variant="outline"
        >
          {isRevokingThis ? "Revoking…" : "Revoke"}
        </Button>
      </div>
    </article>
  );
});

const OAuthGrantsList = memo(function OAuthGrantsList({
  connections,
  filterQuery,
  isRevoking,
  onFilterChange,
  onRevoke,
  revokingClientId,
}: Readonly<{
  connections: readonly OAuthConnection[];
  filterQuery: string;
  isRevoking: boolean;
  onFilterChange: (value: string) => void;
  onRevoke: (clientId: string) => void;
  revokingClientId: string | null;
}>) {
  const visibleConnections = useMemo(
    () => filterOAuthConnections(connections, filterQuery),
    [connections, filterQuery],
  );
  const trimmedQuery = filterQuery.trim();

  return (
    <div className="flex flex-col gap-2.5">
      {connections.length > 3 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Filter authorized MCP clients"
            className="h-9 max-w-sm"
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder="Filter by client name, scope, or ID"
            value={filterQuery}
          />
          {trimmedQuery ? (
            <Button
              onClick={() => onFilterChange("")}
              size="sm"
              type="button"
              variant="ghost"
            >
              Clear
            </Button>
          ) : null}
        </div>
      ) : null}
      {visibleConnections.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          No authorized clients match “{trimmedQuery}”.
        </p>
      ) : (
        visibleConnections.map((connection) => (
          <OAuthGrantRow
            connection={connection}
            isRevoking={isRevoking}
            isRevokingThis={revokingClientId === connection.clientId}
            key={connection.clientId}
            onRevoke={onRevoke}
          />
        ))
      )}
    </div>
  );
});

export const OAuthGrantsCard = memo(function OAuthGrantsCard() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateOAuth } = useWorkspaceInvalidation();
  const connectionsQuery = useOAuthConnectionsQuery();
  const connections = connectionsQuery.data ?? EMPTY_OAUTH_CONNECTIONS;
  const state = useSessionLoadState()(connectionsQuery);
  const [filterQuery, setFilterQuery] = useState("");
  const revoke = useMutation({
    mutationFn: api.revokeOAuthConnection,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateOAuth,
  });

  const handleRevoke = useCallback(
    (clientId: string) => {
      revoke.mutate(clientId);
    },
    [revoke],
  );

  const revokingClientId = revoke.isPending ? (revoke.variables ?? null) : null;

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
          className="h-4 w-4 shrink-0 text-muted-foreground"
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
          <OAuthGrantsList
            connections={connections}
            filterQuery={filterQuery}
            isRevoking={revoke.isPending}
            onFilterChange={setFilterQuery}
            onRevoke={handleRevoke}
            revokingClientId={revokingClientId}
          />
        )}
      </CardContent>
    </Card>
  );
});
