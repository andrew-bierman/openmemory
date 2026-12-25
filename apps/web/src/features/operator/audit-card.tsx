import type { OperatorAuditEntry } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openmemory/ui";
import { useState } from "react";
import { isUnresolved, toLoadState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
import type { OperatorScope } from "./operator-keys";
import {
  OPERATOR_AUDIT_PAGE_SIZE,
  type OperatorClient,
  useOperatorAuditQuery,
} from "./operator-queries";

const EMPTY_ENTRIES: OperatorAuditEntry[] = [];

function formatPlanChange(entry: OperatorAuditEntry) {
  if (!entry.fromPlan && !entry.toPlan) {
    return entry.action;
  }
  return `${entry.fromPlan ?? "—"} → ${entry.toPlan ?? "—"}`;
}

export function AuditCard({
  client,
  scope,
}: Readonly<{ client: OperatorClient; scope: OperatorScope }>) {
  const [limit, setLimit] = useState(OPERATOR_AUDIT_PAGE_SIZE);
  const auditQuery = useOperatorAuditQuery(client, scope, {
    enabled: true,
    limit,
  });
  const state = toLoadState(auditQuery, isUnresolved(auditQuery));
  const entries = auditQuery.data?.entries ?? EMPTY_ENTRIES;
  // A full page means the server may hold older entries.
  const hasMore = entries.length >= limit && !auditQuery.isPlaceholderData;
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="flex-row items-center justify-between gap-2 pb-3">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          Recent audit
        </h2>
        <Badge variant="secondary">
          <PendingValue className="w-4" state={state}>
            {entries.length}
          </PendingValue>
        </Badge>
      </CardHeader>
      <CardContent className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When (UTC)</TableHead>
              <TableHead>Workspace</TableHead>
              <TableHead>Change</TableHead>
              <TableHead>Actor</TableHead>
              <TableHead>Reason</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="whitespace-nowrap text-xs tabular-nums">
                  {entry.createdAt?.replace("T", " ").slice(0, 19) ?? "—"}
                </TableCell>
                <TableCell className="text-xs">
                  {entry.workspaceName ?? entry.workspaceId}
                </TableCell>
                <TableCell className="text-xs">
                  {formatPlanChange(entry)}
                </TableCell>
                <TableCell className="text-xs">
                  {entry.actorEmail ?? "—"}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {entry.reason ?? "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {entries.length === 0 ? (
          <p className="m-0 py-3 text-sm text-muted-foreground">
            {state === "loading"
              ? "Loading audit…"
              : state === "ready"
                ? "No plan changes yet."
                : "Couldn’t load the audit log."}
          </p>
        ) : null}
        {hasMore || auditQuery.isPlaceholderData ? (
          <Button
            className="mt-3 h-10 w-full sm:h-8 sm:w-auto"
            disabled={auditQuery.isFetching}
            onClick={() =>
              setLimit((current) => current + OPERATOR_AUDIT_PAGE_SIZE)
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {auditQuery.isFetching ? "Loading…" : "Show more"}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
