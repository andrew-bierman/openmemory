import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@openmemory/ui";
import { useWorkspace } from "./workspace-context";

/** Local API URL, header tenant, and in-memory bearer token. */
export function LocalConnectionDialog({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Local connection</DialogTitle>
          <DialogDescription>
            Point the dashboard at a local or self-hosted Worker.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="apiUrl">API URL</Label>
            <Input
              id="apiUrl"
              inputMode="url"
              onChange={(event) => setApiUrl(event.target.value)}
              value={apiUrl}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tenant">Tenant</Label>
            <Input
              disabled={!usesLocalTenant}
              id="tenant"
              onChange={(event) => setTenantId(event.target.value)}
              value={tenantId}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="token">Bearer token</Label>
            <Input
              autoComplete="off"
              id="token"
              onChange={(event) => setToken(event.target.value)}
              placeholder="Optional · kept in memory only"
              type="password"
              value={token}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
