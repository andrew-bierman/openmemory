import type { OpenMemoryPlan, OperatorTenant } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
  Label,
  NativeSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openmemory/ui";
import { useDeferredValue, useState } from "react";
import { formatError } from "../../lib/format";
import {
  type OperatorClient,
  type PlanFilter,
  useOperatorTenantsQuery,
  useUpdateTenantPlan,
} from "./operator-queries";
import type { OperatorScope } from "./operator-keys";

const EMPTY_TENANTS: OperatorTenant[] = [];

function PlanBadge({ tenant }: Readonly<{ tenant: OperatorTenant }>) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge variant={tenant.effectivePlan === "pro" ? "default" : "secondary"}>
        {tenant.effectivePlan === "pro" ? "Pro" : "Free"}
      </Badge>
      {tenant.proViaAllowlist ? (
        <Badge variant="outline">allowlist</Badge>
      ) : null}
    </div>
  );
}

function TenantRow({
  disabled,
  onSetPlan,
  tenant,
}: Readonly<{
  disabled: boolean;
  onSetPlan: (tenant: OperatorTenant, plan: OpenMemoryPlan) => void;
  tenant: OperatorTenant;
}>) {
  const nextPlan: OpenMemoryPlan = tenant.plan === "pro" ? "free" : "pro";
  return (
    <TableRow>
      <TableCell className="min-w-0">
        <div className="flex min-w-0 flex-col">
          <strong className="truncate text-sm font-medium text-foreground">
            {tenant.workspaceName}
          </strong>
          <small className="truncate text-xs text-muted-foreground">
            {tenant.workspaceId}
          </small>
        </div>
      </TableCell>
      <TableCell className="min-w-0">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm">{tenant.ownerEmail}</span>
          <small className="truncate text-xs text-muted-foreground">
            {tenant.ownerName}
          </small>
        </div>
      </TableCell>
      <TableCell>
        <PlanBadge tenant={tenant} />
      </TableCell>
      <TableCell className="tabular-nums">{tenant.memberCount}</TableCell>
      <TableCell className="text-right">
        <Button
          disabled={disabled}
          onClick={() => onSetPlan(tenant, nextPlan)}
          size="sm"
          type="button"
          variant={nextPlan === "pro" ? "default" : "outline"}
        >
          {nextPlan === "pro" ? "Promote to Pro" : "Set to Free"}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function TenantFilters({
  onPlanChange,
  onQueryChange,
  onReasonChange,
  plan,
  query,
  reason,
}: Readonly<{
  onPlanChange: (plan: PlanFilter) => void;
  onQueryChange: (value: string) => void;
  onReasonChange: (value: string) => void;
  plan: PlanFilter;
  query: string;
  reason: string;
}>) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_2fr]">
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="operator-tenant-search">Search tenants</Label>
        <Input
          id="operator-tenant-search"
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Email, name, or workspace id"
          type="search"
          value={query}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="operator-plan-filter">Plan</Label>
        <NativeSelect
          id="operator-plan-filter"
          onChange={(event) => onPlanChange(event.target.value as PlanFilter)}
          value={plan}
        >
          <option value="all">All plans</option>
          <option value="free">Free</option>
          <option value="pro">Pro</option>
        </NativeSelect>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="operator-plan-reason">Reason (optional)</Label>
        <Input
          id="operator-plan-reason"
          maxLength={240}
          onChange={(event) => onReasonChange(event.target.value)}
          placeholder="Recorded in the audit log"
          value={reason}
        />
      </div>
    </div>
  );
}

export function TenantsCard({
  client,
  scope,
}: Readonly<{ client: OperatorClient; scope: OperatorScope }>) {
  const [query, setQuery] = useState("");
  const [plan, setPlan] = useState<PlanFilter>("all");
  const [reason, setReason] = useState("");
  const deferredQuery = useDeferredValue(query.trim());
  const tenantsQuery = useOperatorTenantsQuery(client, scope, {
    enabled: true,
    plan,
    q: deferredQuery,
  });
  const updatePlan = useUpdateTenantPlan(client);
  const tenants = tenantsQuery.data?.tenants ?? EMPTY_TENANTS;

  function setTenantPlan(tenant: OperatorTenant, nextPlan: OpenMemoryPlan) {
    if (updatePlan.isPending) {
      return;
    }
    updatePlan.mutate(
      {
        input: { plan: nextPlan, reason: reason.trim() || undefined },
        workspaceId: tenant.workspaceId,
      },
      { onSuccess: () => setReason("") },
    );
  }

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="flex-row items-center justify-between gap-2 pb-3">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          Tenants
        </h2>
        <Badge variant="secondary">{tenantsQuery.data?.total ?? 0}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <TenantFilters
          onPlanChange={setPlan}
          onQueryChange={setQuery}
          onReasonChange={setReason}
          plan={plan}
          query={query}
          reason={reason}
        />
        {tenantsQuery.error || updatePlan.error ? (
          <p className="m-0 text-sm text-destructive" role="alert">
            {formatError(tenantsQuery.error ?? updatePlan.error)}
          </p>
        ) : null}
        <div className="min-w-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Workspace</TableHead>
                <TableHead>Owner</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Members</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenants.map((tenant) => (
                <TenantRow
                  disabled={updatePlan.isPending}
                  key={tenant.workspaceId}
                  onSetPlan={setTenantPlan}
                  tenant={tenant}
                />
              ))}
            </TableBody>
          </Table>
          {tenants.length === 0 ? (
            <p className="m-0 py-3 text-sm text-muted-foreground">
              {tenantsQuery.isPending
                ? "Loading tenants…"
                : "No tenants match."}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
