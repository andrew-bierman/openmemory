import type { OpenMemoryPlan, OperatorTenant } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { useDeferredValue, useMemo, useState } from "react";
import { firstFieldError } from "../../lib/form-errors";
import { formatError } from "../../lib/format";
import {
  type OperatorClient,
  type PlanFilter,
  useOperatorTenantsQuery,
  useUpdateTenantPlan,
} from "./operator-queries";
import { isUnresolved, toLoadState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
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

const REASON_MAX_LENGTH = 240;

const PLAN_FILTERS: ReadonlyArray<{ label: string; value: PlanFilter }> = [
  { label: "All plans", value: "all" },
  { label: "Free", value: "free" },
  { label: "Pro", value: "pro" },
];

function isPlanFilter(value: string): value is PlanFilter {
  return PLAN_FILTERS.some((option) => option.value === value);
}

function TenantFilters({
  onPlanChange,
  onQueryChange,
  plan,
  query,
}: Readonly<{
  onPlanChange: (plan: PlanFilter) => void;
  onQueryChange: (value: string) => void;
  plan: PlanFilter;
  query: string;
}>) {
  return (
    <>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="operator-tenant-search">Search tenants</Label>
        <Input
          className="h-10 sm:h-9"
          id="operator-tenant-search"
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Email, name, or workspace id"
          type="search"
          value={query}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="operator-plan-filter">Plan</Label>
        <Select
          onValueChange={(next) => {
            if (isPlanFilter(next)) {
              onPlanChange(next);
            }
          }}
          value={plan}
        >
          <SelectTrigger className="h-10 sm:h-9" id="operator-plan-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PLAN_FILTERS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}

type PlanChange = { plan: OpenMemoryPlan; tenant: OperatorTenant };

/**
 * Plan changes go through a TanStack Form holding the audit reason; each
 * row's button submits the form with its tenant and target plan as meta.
 */
function usePlanChangeForm(client: OperatorClient) {
  const updatePlan = useUpdateTenantPlan(client);
  const form = useForm({
    defaultValues: { reason: "" },
    onSubmitMeta: null as PlanChange | null,
    onSubmit: async ({ formApi, meta, value }) => {
      if (!meta || updatePlan.isPending) {
        return;
      }
      try {
        await updatePlan.mutateAsync({
          input: { plan: meta.plan, reason: value.reason.trim() || undefined },
          workspaceId: meta.tenant.workspaceId,
        });
        formApi.reset();
      } catch {
        // Surfaced through `updatePlan.error`.
      }
    },
  });
  return { form, updatePlan };
}

export function TenantsCard({
  client,
  scope,
}: Readonly<{ client: OperatorClient; scope: OperatorScope }>) {
  const [query, setQuery] = useState("");
  const [plan, setPlan] = useState<PlanFilter>("all");
  const deferredQuery = useDeferredValue(query.trim());
  const tenantsQuery = useOperatorTenantsQuery(client, scope, {
    enabled: true,
    plan,
    q: deferredQuery,
  });
  const { form, updatePlan } = usePlanChangeForm(client);
  const state = toLoadState(tenantsQuery, isUnresolved(tenantsQuery));
  const pages = tenantsQuery.data?.pages;
  const tenants = useMemo(
    () => pages?.flatMap((page) => page.tenants) ?? EMPTY_TENANTS,
    [pages],
  );
  const total = pages?.[0]?.total ?? 0;

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="flex-row items-center justify-between gap-2 pb-3">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          Tenants
        </h2>
        <Badge variant="secondary">
          <PendingValue className="w-4" state={state}>
            {total}
          </PendingValue>
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_2fr]">
          <TenantFilters
            onPlanChange={setPlan}
            onQueryChange={setQuery}
            plan={plan}
            query={query}
          />
          <form.Field
            name="reason"
            validators={{
              onChange: ({ value }) =>
                value.length > REASON_MAX_LENGTH
                  ? `Use ${REASON_MAX_LENGTH} characters or fewer.`
                  : undefined,
            }}
          >
            {(field) => {
              const error = firstFieldError(field.state.meta.errors);
              return (
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="operator-plan-reason">
                    Reason (optional)
                  </Label>
                  <Input
                    aria-invalid={error ? true : undefined}
                    className="h-10 sm:h-9"
                    id="operator-plan-reason"
                    maxLength={REASON_MAX_LENGTH}
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Recorded in the audit log"
                    value={field.state.value}
                  />
                  {error ? (
                    <p className="m-0 text-xs text-destructive" role="alert">
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            }}
          </form.Field>
        </div>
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
                  onSetPlan={(target, nextPlan) =>
                    void form.handleSubmit({ plan: nextPlan, tenant: target })
                  }
                  tenant={tenant}
                />
              ))}
            </TableBody>
          </Table>
          {tenants.length === 0 ? (
            <p className="m-0 py-3 text-sm text-muted-foreground">
              {state === "loading"
                ? "Loading tenants…"
                : state === "ready"
                  ? "No tenants match."
                  : "Tenants are unavailable."}
            </p>
          ) : null}
        </div>
        {tenantsQuery.hasNextPage ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground tabular-nums">
              Showing {tenants.length} of {total}
            </span>
            <Button
              className="h-10 sm:h-8"
              disabled={tenantsQuery.isFetchingNextPage}
              onClick={() => void tenantsQuery.fetchNextPage()}
              size="sm"
              type="button"
              variant="outline"
            >
              {tenantsQuery.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
