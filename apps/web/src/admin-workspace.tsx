import type {
  Account,
  AccountDeletionResult,
  OAuthConnection,
} from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  InfoTooltip,
  Input,
  Label,
  Separator,
} from "@openmemory/ui";
import {
  ChevronDown,
  ExternalLink,
  Gauge,
  KeyRound,
  LogOut,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import {
  type AuthUser,
  buildLoginHref,
  cleanBaseUrl,
  safeGitHubIssueUrl,
  UserAvatar,
} from "./admin-components";

function formatIsoText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function AdminWorkspace({
  account,
  apiUrl,
  connections,
  deleteConfirmEmail,
  deleteConfirmTenantId,
  isLoading,
  lastAccountDeletion,
  loginRedirect,
  onDeleteAccount,
  onRevoke,
  onSaveProfile,
  onRenameWorkspace,
  onSignOut,
  profileName,
  sessionUser,
  setApiUrl,
  setDeleteConfirmEmail,
  setDeleteConfirmTenantId,
  setProfileName,
  setTenantId,
  setToken,
  setWorkspaceName,
  tenantId,
  token,
  usesLocalTenant,
  workspaceName,
  teamPanel,
}: Readonly<{
  account: Account | null;
  apiUrl: string;
  connections: OAuthConnection[];
  deleteConfirmEmail: string;
  deleteConfirmTenantId: string;
  isLoading: boolean;
  lastAccountDeletion: AccountDeletionResult | null;
  loginRedirect?: string;
  onDeleteAccount: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onRevoke: (clientId: string) => Promise<void>;
  onSaveProfile: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onRenameWorkspace: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onSignOut: () => Promise<void>;
  profileName: string;
  sessionUser: AuthUser | null;
  setApiUrl: (value: string) => void;
  setDeleteConfirmEmail: (value: string) => void;
  setDeleteConfirmTenantId: (value: string) => void;
  setProfileName: (value: string) => void;
  setTenantId: (value: string) => void;
  setToken: (value: string) => void;
  setWorkspaceName: (value: string) => void;
  tenantId: string;
  token: string;
  usesLocalTenant: boolean;
  workspaceName: string;
  teamPanel: ReactNode;
}>) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(usesLocalTenant);
  const baseUrl = cleanBaseUrl(apiUrl);
  const loginHref = buildLoginHref(apiUrl, loginRedirect);
  const plan = account?.plan ?? "free";
  const limits = account?.limits;
  const usage = account?.usage;
  const upgradeUrl = safeGitHubIssueUrl(account?.limitRequestUrl);
  const canDeleteAccount =
    Boolean(account && sessionUser) &&
    deleteConfirmEmail.trim().toLowerCase() ===
      account?.user.email.trim().toLowerCase() &&
    deleteConfirmTenantId.trim().toLowerCase() ===
      account?.workspace.tenantId.trim().toLowerCase();

  useEffect(() => {
    if (usesLocalTenant) {
      setRuntimeOpen(true);
    }
  }, [usesLocalTenant]);

  const displayName =
    account?.user.name ??
    sessionUser?.name ??
    (usesLocalTenant ? "Local user" : "Not signed in");
  const identitySubline = sessionUser
    ? `${sessionUser.email}${account?.workspace.name ? ` · ${account.workspace.name}` : ""}`
    : usesLocalTenant
      ? `Header tenant for local development · ${tenantId}`
      : "Sign in with GitHub or email";

  return (
    <div className="admin-grid grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              Account
            </h2>
            <Badge variant={sessionUser ? "default" : "outline"}>
              {sessionUser
                ? "Signed in"
                : usesLocalTenant
                  ? "Local mode"
                  : "Signed out"}
            </Badge>
          </div>
          {sessionUser ? (
            <Button
              disabled={isLoading}
              onClick={() => void onSignOut()}
              size="sm"
              type="button"
              variant="outline"
            >
              <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
              Sign out
            </Button>
          ) : (
            <a
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              href={loginHref}
            >
              Sign in
            </a>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <UserAvatar
              email={account?.user.email ?? sessionUser?.email}
              image={sessionUser?.image}
              name={account?.user.name ?? sessionUser?.name}
              size="lg"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <strong className="truncate text-sm font-semibold text-foreground">
                {displayName}
              </strong>
              <small className="break-words text-xs text-muted-foreground">
                {identitySubline}
              </small>
            </div>
          </div>

          <Separator />

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <form
              className="flex min-w-0 flex-col gap-2.5"
              onSubmit={onSaveProfile}
            >
              <h3 className="text-xs font-semibold text-muted-foreground">
                User profile
              </h3>
              <div className="grid gap-1.5">
                <Label htmlFor="profile-name">Display name</Label>
                <Input
                  disabled={!sessionUser}
                  id="profile-name"
                  onChange={(event) => setProfileName(event.target.value)}
                  value={profileName}
                />
              </div>
              <Button
                className="w-fit"
                disabled={isLoading || !sessionUser || !profileName.trim()}
                size="sm"
                type="submit"
                variant="outline"
              >
                Save profile
              </Button>
            </form>

            <form
              className="flex min-w-0 flex-col gap-2.5"
              onSubmit={onRenameWorkspace}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-muted-foreground">
                  Personal workspace name
                </h3>
                {account ? (
                  <InfoTooltip
                    content={`Tenant ID: ${account.workspace.tenantId}`}
                    label="Workspace tenant ID"
                  />
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="workspace-name">Workspace name</Label>
                <Input
                  disabled={!sessionUser}
                  id="workspace-name"
                  onChange={(event) => setWorkspaceName(event.target.value)}
                  value={workspaceName}
                />
              </div>
              <Button
                className="w-fit"
                disabled={isLoading || !sessionUser || !workspaceName.trim()}
                size="sm"
                type="submit"
              >
                Save workspace
              </Button>
            </form>
          </div>
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-3 pb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              Usage &amp; tier
            </h2>
            {usage ? (
              <InfoTooltip
                content={`Daily quotas reset at midnight UTC (${formatIsoText(usage.resetsAt)}).`}
                label="Quota reset schedule"
              />
            ) : null}
          </div>
          <Badge variant={plan === "pro" ? "default" : "secondary"}>
            {plan === "pro" ? "Pro" : "Free"}
          </Badge>
        </CardHeader>
        <CardContent>
          {limits && usage ? (
            <div className="flex flex-col gap-4">
              <div className="grid gap-3">
                <UsageMeter
                  current={usage.activeMemories}
                  label="Active memories"
                  limit={limits.maxMemories}
                />
                <UsageMeter
                  current={usage.dailyWrites}
                  label="Daily writes (UTC)"
                  limit={limits.dailyWrites}
                />
                <UsageMeter
                  current={usage.dailyRecalls}
                  label="Daily recalls (UTC)"
                  limit={limits.dailyRecalls}
                />
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border pt-3 text-xs sm:grid-cols-3">
                <CompactQuotaStat
                  label="Exports / day"
                  value={`${usage.dailyExports} / ${limits.dailyExports}`}
                />
                <CompactQuotaStat
                  label="OAuth clients"
                  value={`${usage.oauthClients ?? 0} / ${limits.maxOAuthClients}`}
                />
                <CompactQuotaStat
                  label="Members"
                  value={`${usage.workspaceMembers ?? account?.members.length ?? 0} / ${limits.maxWorkspaceMembers}`}
                />
                <CompactQuotaStat
                  label="Rate limit"
                  value={`${limits.requestsPerMinute} req/min`}
                />
                <CompactQuotaStat
                  label="AI rerank"
                  value={limits.allowAiRerank ? "Included" : "Pro"}
                />
                <CompactQuotaStat
                  label="Async ingest"
                  value={limits.allowAsyncIngestion ? "Included" : "Pro"}
                />
              </div>

              {upgradeUrl ? (
                <a
                  className="inline-flex h-8 w-fit max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  href={upgradeUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Gauge aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {plan === "pro"
                      ? "Request higher limits on GitHub"
                      : "Request more usage / Pro tier on GitHub"}
                  </span>
                  <ExternalLink
                    aria-hidden="true"
                    className="h-3 w-3 shrink-0 text-muted-foreground"
                  />
                </a>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Sign in to view plan quotas.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
        <Collapsible onOpenChange={setRuntimeOpen} open={runtimeOpen}>
          <CollapsibleTrigger asChild>
            <button
              className="flex min-h-12 w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={
                    usesLocalTenant
                      ? "h-2 w-2 shrink-0 rounded-full bg-amber-500"
                      : "h-2 w-2 shrink-0 rounded-full bg-emerald-500"
                  }
                />
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Runtime &amp; connection
                </h2>
                <Badge variant="outline">
                  {usesLocalTenant ? "Local worker" : "Hosted worker"}
                </Badge>
              </span>
              <ChevronDown
                aria-hidden="true"
                className={
                  runtimeOpen
                    ? "h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                    : "h-4 w-4 shrink-0 text-muted-foreground transition-transform"
                }
              />
            </button>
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
                    id="admin-token"
                    onChange={(event) => setToken(event.target.value)}
                    placeholder="Optional"
                    type="password"
                    value={token}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
                <span>
                  API:{" "}
                  <strong className="font-medium text-foreground">
                    {baseUrl || "Same-origin"}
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

      {teamPanel}

      <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
        <CardHeader className="flex-row items-center justify-between gap-3 pb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              MCP client access
            </h2>
            <Badge variant="secondary">{connections.length}</Badge>
          </div>
          <KeyRound
            aria-hidden="true"
            className="h-4 w-4 text-muted-foreground"
          />
        </CardHeader>
        <CardContent>
          {connections.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              No authorized clients.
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
                    <pre className="context m-0 min-w-0 overflow-x-auto break-all rounded-md border border-border bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground">
                      {connection.clientId}
                    </pre>
                  </div>
                  <Button
                    className="w-fit shrink-0"
                    onClick={() => void onRevoke(connection.clientId)}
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

      <Card className="admin-card min-w-0 overflow-hidden border-red-200 dark:border-red-900/60 lg:col-span-2">
        <Collapsible onOpenChange={setDeleteOpen} open={deleteOpen}>
          <div className="flex min-h-12 w-full items-center justify-between gap-2 pr-5">
            <CollapsibleTrigger asChild>
              <button
                className="flex min-h-12 flex-1 items-center gap-2.5 px-5 py-3 text-left transition-colors hover:bg-red-50/40 dark:hover:bg-red-950/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                type="button"
              >
                <Trash2
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                />
                <span className="text-sm font-semibold tracking-tight text-foreground">
                  Delete account
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={
                    deleteOpen
                      ? "ml-auto h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                      : "ml-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform"
                  }
                />
              </button>
            </CollapsibleTrigger>
            <InfoTooltip
              content="Permanently deletes graph data, Vectorize entries, R2 exports, sessions, OAuth grants, and user record."
              label="Account deletion impact"
            />
          </div>
          <CollapsibleContent className="border-t border-red-200/70 dark:border-red-900/50 px-5 pt-4 pb-5">
            <div className="flex flex-col gap-4">
              <div className="flex min-w-0 items-center gap-3 rounded-lg border border-red-200 bg-red-50/60 px-3.5 py-2.5 dark:border-red-900/60 dark:bg-red-950/30">
                <ShieldCheck
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                />
                <span className="min-w-0 break-words text-xs font-medium text-red-900 dark:text-red-200">
                  {account
                    ? `Permanent removal of tenant ${account.workspace.tenantId}`
                    : "Hosted session required"}
                </span>
              </div>
              <form
                className="flex flex-col gap-3.5"
                onSubmit={onDeleteAccount}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="delete-email">Confirm email</Label>
                    <Input
                      disabled={!account || isLoading}
                      id="delete-email"
                      onChange={(event) =>
                        setDeleteConfirmEmail(event.target.value)
                      }
                      placeholder={account?.user.email ?? "you@example.com"}
                      type="email"
                      value={deleteConfirmEmail}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="delete-tenant">Confirm tenant id</Label>
                    <Input
                      disabled={!account || isLoading}
                      id="delete-tenant"
                      onChange={(event) =>
                        setDeleteConfirmTenantId(event.target.value)
                      }
                      placeholder={account?.workspace.tenantId ?? "tenant id"}
                      value={deleteConfirmTenantId}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    disabled={isLoading || !canDeleteAccount}
                    size="sm"
                    type="submit"
                    variant="destructive"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    Delete account
                  </Button>
                  {lastAccountDeletion ? (
                    <span className="text-xs text-muted-foreground">
                      Deleted {lastAccountDeletion.graph.memoriesDeleted}{" "}
                      memories and {lastAccountDeletion.graph.exports.deleted}{" "}
                      R2 exports
                    </span>
                  ) : null}
                </div>
              </form>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>
    </div>
  );
}

function UsageMeter({
  current,
  label,
  limit,
}: Readonly<{ current: number; label: string; limit: number }>) {
  const ratio = limit > 0 ? Math.min(1, current / limit) : 0;
  const percent = Math.round(ratio * 100);
  const barColor =
    ratio >= 0.95
      ? "bg-red-600 dark:bg-red-500"
      : ratio >= 0.8
        ? "bg-amber-500"
        : "bg-primary";

  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-muted-foreground">{label}</span>
        <strong className="font-semibold text-foreground tabular-nums">
          {current} / {limit}
        </strong>
      </div>
      <div
        aria-hidden="true"
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${Math.max(current > 0 ? 4 : 0, percent)}%` }}
        />
      </div>
    </div>
  );
}

function CompactQuotaStat({
  label,
  value,
}: Readonly<{ label: string; value: string }>) {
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
