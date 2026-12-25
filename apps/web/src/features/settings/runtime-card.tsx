import {
  Badge,
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
  StatusDot,
} from "@openmemory/ui";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { PendingValue } from "../workspace/pending-value";
import { useWorkspace } from "../workspace/workspace-context";

export function RuntimeCard() {
  const {
    apiBaseUrl,
    apiUrl,
    hasLoadedConnection,
    setApiUrl,
    setTenantId,
    setToken,
    tenantId,
    token,
    usesLocalTenant,
  } = useWorkspace();
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const isOpen = openOverride ?? usesLocalTenant;

  return (
    <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
      <Collapsible onOpenChange={setOpenOverride} open={isOpen}>
        <CollapsibleTrigger asChild>
          <Button
            className="group h-auto min-h-12 w-full justify-between gap-3 rounded-none px-5 py-3 text-left whitespace-normal"
            type="button"
            variant="ghost"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <StatusDot
                tone={
                  hasLoadedConnection
                    ? usesLocalTenant
                      ? "warn"
                      : "ok"
                    : "idle"
                }
              />
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Runtime &amp; connection
              </h2>
              <Badge variant="outline">
                <PendingValue
                  className="w-20"
                  state={hasLoadedConnection ? "ready" : "loading"}
                >
                  {usesLocalTenant ? "Local worker" : "Hosted worker"}
                </PendingValue>
              </Badge>
            </span>
            <ChevronDown
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border px-5 pt-4 pb-5">
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor="admin-api-url">API URL</Label>
                <Input
                  id="admin-api-url"
                  onChange={(event) => setApiUrl(event.target.value)}
                  value={apiUrl}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="admin-tenant">Local tenant</Label>
                <Input
                  disabled={!usesLocalTenant}
                  id="admin-tenant"
                  onChange={(event) => setTenantId(event.target.value)}
                  value={tenantId}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="admin-token">Bearer token</Label>
                <Input
                  autoComplete="off"
                  id="admin-token"
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Optional (kept in memory only)"
                  type="password"
                  value={token}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
              <span>
                API:{" "}
                <strong className="font-medium text-foreground">
                  {apiBaseUrl || "Same-origin"}
                </strong>
              </span>
              <span>
                Auth:{" "}
                <strong className="font-medium text-foreground">
                  {usesLocalTenant
                    ? "x-openmemory-user-id"
                    : "Better Auth session"}
                </strong>
              </span>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
