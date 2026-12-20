import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
} from "@openmemory/ui";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useWorkspace } from "./workspace-context";

export function LocalConnectionCollapsible() {
  const [open, setOpen] = useState(false);
  const {
    apiUrl,
    setApiUrl,
    setTenantId,
    setToken,
    tenantId,
    token,
    usesLocalTenant,
  } = useWorkspace();
  return (
    <Collapsible
      className="overflow-hidden rounded-lg border border-border bg-card"
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className="flex h-8 w-full items-center justify-between gap-2 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span>Local connection</span>
          <ChevronDown
            aria-hidden="true"
            className={
              open
                ? "h-3.5 w-3.5 rotate-180 text-muted-foreground transition-transform"
                : "h-3.5 w-3.5 text-muted-foreground transition-transform"
            }
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 border-t border-border p-2.5">
        <div className="grid gap-1">
          <Label htmlFor="apiUrl">API URL</Label>
          <Input
            id="apiUrl"
            onChange={(event) => setApiUrl(event.target.value)}
            value={apiUrl}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="tenant">Tenant</Label>
          <Input
            disabled={!usesLocalTenant}
            id="tenant"
            onChange={(event) => setTenantId(event.target.value)}
            value={tenantId}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="token">Bearer token</Label>
          <Input
            autoComplete="off"
            id="token"
            onChange={(event) => setToken(event.target.value)}
            placeholder="Optional"
            type="password"
            value={token}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
