import type { Account } from "@openmemory/client";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  InfoTooltip,
} from "@openmemory/ui";
import { ExternalLink, Gauge } from "lucide-react";
import { memo, type ReactNode } from "react";
import { safeGitHubIssueUrl } from "../../lib/urls";
import type { LoadState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
import {
  computeUsageMeterState,
  formatQuotaResetUtc,
  type UsageMeterTone,
} from "./settings-model";

const METER_TONE_CLASS: Readonly<Record<UsageMeterTone, string>> = {
  critical: "bg-red-600 dark:bg-red-500",
  normal: "bg-primary",
  warn: "bg-amber-500",
};

/** Omit `current` and `limit` while they load. */
const UsageMeter = memo(function UsageMeter({
  current = 0,
  label,
  limit,
}: Readonly<{ current?: number; label: string; limit?: number }>) {
  const { barWidthPercent, percent, remaining, tone } = computeUsageMeterState(
    current,
    limit,
  );
  const isReady = limit !== undefined;
  return (
    <div
      className="grid gap-1.5"
      title={
        isReady
          ? `${current.toLocaleString("en-US")} used · ${remaining.toLocaleString("en-US")} remaining (${percent}%)`
          : undefined
      }
    >
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span className="inline-flex items-baseline gap-1.5 tabular-nums">
          <strong className="font-semibold text-foreground">
            <PendingValue
              className="w-16"
              state={isReady ? "ready" : "loading"}
            >
              {current} / {limit}
            </PendingValue>
          </strong>
          {isReady ? (
            <span className="text-[11px] text-muted-foreground">
              ({percent}%)
            </span>
          ) : null}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full transition-all ${METER_TONE_CLASS[tone]}`}
          style={{ width: `${barWidthPercent}%` }}
        />
      </div>
    </div>
  );
});

function CompactQuotaStat({
  label,
  value,
}: Readonly<{ label: string; value: ReactNode }>) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[11px] font-medium text-muted-foreground">
        {label}
      </span>
      <strong className="truncate text-xs font-semibold text-foreground tabular-nums">
        {value}
      </strong>
    </div>
  );
}

function UpgradeLink({
  href,
  isPro,
}: Readonly<{ href: string; isPro: boolean }>) {
  return (
    <a
      className="inline-flex h-8 w-fit max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      <Gauge aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">
        {isPro
          ? "Request higher limits on GitHub"
          : "Request more usage / Pro tier on GitHub"}
      </span>
      <ExternalLink
        aria-hidden="true"
        className="h-3 w-3 shrink-0 text-muted-foreground"
      />
    </a>
  );
}

const METER_LABELS = {
  activeMemories: "Active memories",
  dailyRecalls: "Daily recalls (UTC)",
  dailyWrites: "Daily writes (UTC)",
} as const;
const STAT_LABELS = {
  asyncIngest: "Async ingest",
  exports: "Exports / day",
  members: "Members",
  oauthClients: "OAuth clients",
  rateLimit: "Rate limit",
  rerank: "AI rerank",
} as const;

/** The quota layout with placeholders, so the card keeps its height. */
function QuotaPlaceholder() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <div className="grid gap-3">
        {Object.values(METER_LABELS).map((label) => (
          <UsageMeter key={label} label={label} />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border pt-3 text-xs sm:grid-cols-3">
        {Object.values(STAT_LABELS).map((label) => (
          <CompactQuotaStat
            key={label}
            label={label}
            value={
              <PendingValue className="w-12" state="loading">
                {null}
              </PendingValue>
            }
          />
        ))}
      </div>
    </div>
  );
}

type PlanLimits = NonNullable<Account["limits"]>;
type PlanUsage = NonNullable<Account["usage"]>;

function QuotaDetails({
  account,
  limits,
  usage,
}: Readonly<{ account: Account; limits: PlanLimits; usage: PlanUsage }>) {
  const upgradeUrl = safeGitHubIssueUrl(account.limitRequestUrl);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3">
        <UsageMeter
          current={usage.activeMemories}
          label={METER_LABELS.activeMemories}
          limit={limits.maxMemories}
        />
        <UsageMeter
          current={usage.dailyWrites}
          label={METER_LABELS.dailyWrites}
          limit={limits.dailyWrites}
        />
        <UsageMeter
          current={usage.dailyRecalls}
          label={METER_LABELS.dailyRecalls}
          limit={limits.dailyRecalls}
        />
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border pt-3 text-xs sm:grid-cols-3">
        <CompactQuotaStat
          label={STAT_LABELS.exports}
          value={`${usage.dailyExports} / ${limits.dailyExports}`}
        />
        <CompactQuotaStat
          label={STAT_LABELS.oauthClients}
          value={`${usage.oauthClients ?? "—"} / ${limits.maxOAuthClients}`}
        />
        <CompactQuotaStat
          label={STAT_LABELS.members}
          value={`${usage.workspaceMembers ?? account.members.length} / ${limits.maxWorkspaceMembers}`}
        />
        <CompactQuotaStat
          label={STAT_LABELS.rateLimit}
          value={`${limits.requestsPerMinute} req/min`}
        />
        <CompactQuotaStat
          label={STAT_LABELS.rerank}
          value={limits.allowAiRerank ? "Included" : "Pro"}
        />
        <CompactQuotaStat
          label={STAT_LABELS.asyncIngest}
          value={limits.allowAsyncIngestion ? "Included" : "Pro"}
        />
      </div>
      {upgradeUrl ? (
        <UpgradeLink href={upgradeUrl} isPro={account.plan === "pro"} />
      ) : null}
    </div>
  );
}

export const UsageTierCard = memo(function UsageTierCard({
  account,
  state,
}: Readonly<{ account: Account | null; state: LoadState }>) {
  const isPro = account?.plan === "pro";
  return (
    <Card className="admin-card min-w-0 overflow-hidden">
      <CardHeader className="flex-row items-center justify-between gap-3 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Usage &amp; tier
          </h2>
          {account?.usage ? (
            <InfoTooltip
              content={`Daily quotas reset at midnight UTC (${formatQuotaResetUtc(account.usage.resetsAt)}).`}
              label="Quota reset schedule"
            />
          ) : null}
        </div>
        {state === "disabled" ? null : (
          <Badge variant={isPro ? "default" : "secondary"}>
            <PendingValue state={state}>{isPro ? "Pro" : "Free"}</PendingValue>
          </Badge>
        )}
      </CardHeader>
      <CardContent>
        {state === "loading" ? (
          <QuotaPlaceholder />
        ) : account?.limits && account.usage ? (
          <QuotaDetails
            account={account}
            limits={account.limits}
            usage={account.usage}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {state === "disabled"
              ? "Sign in to view plan quotas."
              : "Plan quotas are unavailable."}
          </p>
        )}
      </CardContent>
    </Card>
  );
});
