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
  Input,
  Label,
} from "@openmemory/ui";
import {
  Building2,
  ChevronDown,
  ExternalLink,
  Gauge,
  HelpCircle,
  KeyRound,
  LogIn,
  LogOut,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
} from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

function formatIsoText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function safeGitHubIssueUrl(
  url: string | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (
      parsed.origin === "https://github.com" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/issues\/new$/.test(
        parsed.pathname,
      )
    ) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export type AuthUser = {
  id: string;
  email: string;
  name?: string;
};

export function AccountStatus({
  account,
  apiUrl,
  collapsed = false,
  loginRedirect,
  sessionUser,
  tenantId,
  usesLocalTenant,
  onSignOut,
}: Readonly<{
  account?: Account | null;
  apiUrl: string;
  collapsed?: boolean;
  loginRedirect?: string;
  sessionUser: AuthUser | null;
  tenantId: string;
  usesLocalTenant: boolean;
  onSignOut: () => Promise<void>;
}>) {
  const loginHref = buildLoginHref(apiUrl, loginRedirect);
  const plan = account?.plan;
  const upgradeUrl = safeGitHubIssueUrl(account?.limitRequestUrl);
  const identityLabel = sessionUser ? sessionUser.email : "Not signed in";
  const secondaryLabel = sessionUser
    ? account?.limits
      ? `${account.usage?.activeMemories ?? 0}/${account.limits.maxMemories} memories`
      : "Signed in"
    : usesLocalTenant
      ? tenantId
      : "Email sign-in";

  if (collapsed) {
    return (
      <div
        className="flex flex-col items-center gap-1.5 rounded-lg border border-zinc-200 bg-white p-1.5"
        title={identityLabel}
      >
        <div
          className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-zinc-100 text-zinc-500"
          aria-hidden="true"
        >
          <UserRound className="h-4 w-4" />
        </div>
        {sessionUser ? (
          <Button
            aria-label="Sign out"
            className="h-7 w-7"
            onClick={() => void onSignOut()}
            size="icon"
            title="Sign out"
            type="button"
            variant="ghost"
          >
            <LogOut aria-hidden="true" className="h-4 w-4" />
          </Button>
        ) : (
          <a
            aria-label="Sign in"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
            href={loginHref}
            title="Sign in"
          >
            <LogIn aria-hidden="true" className="h-4 w-4" />
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-2.5 shadow-xs">
      <div className="account-summary flex min-w-0 items-center gap-2">
        <div
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-100 text-zinc-500"
          aria-hidden="true"
        >
          <UserRound className="h-4 w-4" />
        </div>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <strong
              className="block min-w-0 truncate text-xs font-semibold text-zinc-950"
              title={identityLabel}
            >
              {identityLabel}
            </strong>
            {plan ? (
              <Badge
                className="shrink-0 px-1.5 py-0 text-[10px]"
                variant={plan === "pro" ? "default" : "secondary"}
              >
                {plan === "pro" ? "Pro" : "Free"}
              </Badge>
            ) : null}
          </span>
          <small
            className="block min-w-0 truncate text-[11px] text-zinc-600"
            title={secondaryLabel}
          >
            {secondaryLabel}
          </small>
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {sessionUser && upgradeUrl && plan !== "pro" ? (
          <a
            className="truncate text-[11px] font-medium text-zinc-600 underline underline-offset-4 transition-colors hover:text-zinc-950"
            href={upgradeUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Upgrade on GitHub
          </a>
        ) : null}
        {sessionUser ? (
          <Button
            className="h-7 w-full justify-center text-xs"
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
            className={
              usesLocalTenant
                ? "inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
                : "inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-zinc-950 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
            }
            href={loginHref}
          >
            <LogIn aria-hidden="true" className="h-3.5 w-3.5" />
            Sign in
          </a>
        )}
      </div>
    </div>
  );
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

  return (
    <div className="admin-grid grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            Account
          </h2>
          <Badge variant={sessionUser ? "default" : "outline"}>
            {sessionUser
              ? "Signed in"
              : usesLocalTenant
                ? "Local mode"
                : "Signed out"}
          </Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-3.5">
          <StatusBanner
            icon={<UserRound aria-hidden="true" className="h-4 w-4" />}
            primary={
              sessionUser
                ? sessionUser.email
                : usesLocalTenant
                  ? tenantId
                  : "Not signed in"
            }
            secondary={
              sessionUser
                ? sessionUser.id
                : usesLocalTenant
                  ? "Header tenant for local development"
                  : "Sign in to use hosted tenant identity"
            }
          />
          {sessionUser ? (
            <Button
              className="w-fit"
              disabled={isLoading}
              onClick={() => void onSignOut()}
              type="button"
              variant="outline"
            >
              Sign out
            </Button>
          ) : (
            <a
              className="inline-flex h-9 w-fit items-center justify-center rounded-md bg-zinc-950 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
              href={loginHref}
            >
              Sign in to OpenMemory
            </a>
          )}
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            Usage &amp; tier
          </h2>
          <Badge variant={plan === "pro" ? "default" : "secondary"}>
            {plan === "pro" ? "Pro" : "Free"}
          </Badge>
        </CardHeader>
        <CardContent>
          {limits && usage ? (
            <div className="flex flex-col gap-3.5">
              <div className="divide-y divide-zinc-200 text-sm">
                <RuntimeRow
                  label="Active memories"
                  value={`${usage.activeMemories} / ${limits.maxMemories}`}
                />
                <RuntimeRow
                  label="Daily writes (UTC)"
                  value={`${usage.dailyWrites} / ${limits.dailyWrites}`}
                />
                <RuntimeRow
                  label="Daily recalls (UTC)"
                  value={`${usage.dailyRecalls} / ${limits.dailyRecalls}`}
                />
                <RuntimeRow
                  label="Daily exports (UTC)"
                  value={`${usage.dailyExports} / ${limits.dailyExports}`}
                />
                <RuntimeRow
                  label="OAuth clients"
                  value={`${usage.oauthClients ?? 0} / ${limits.maxOAuthClients}`}
                />
                <RuntimeRow
                  label="Workspace members"
                  value={`${usage.workspaceMembers ?? account?.members.length ?? 0} / ${limits.maxWorkspaceMembers}`}
                />
                <RuntimeRow
                  label="Rate limit"
                  value={`${limits.requestsPerMinute} req/min`}
                />
                <RuntimeRow
                  label="AI reranking"
                  value={limits.allowAiRerank ? "Included" : "Pro tier"}
                />
                <RuntimeRow
                  label="Async ingestion"
                  value={limits.allowAsyncIngestion ? "Included" : "Pro tier"}
                />
              </div>
              <div className="flex items-center gap-1.5 text-xs text-zinc-600">
                <span>Resets at midnight UTC</span>
                <span
                  aria-label={`Next reset at ${formatIsoText(usage.resetsAt)}`}
                  className="inline-flex text-zinc-500"
                  title={`Next reset at ${formatIsoText(usage.resetsAt)}`}
                >
                  <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
              </div>
              {upgradeUrl ? (
                <a
                  className="inline-flex h-9 w-fit max-w-full items-center gap-2 rounded-md border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
                  href={upgradeUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Gauge aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {plan === "pro"
                      ? "Request higher limits on GitHub"
                      : "Request more usage / Pro tier on GitHub"}
                  </span>
                  <ExternalLink
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0"
                  />
                </a>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-zinc-500">
              Sign in to view your workspace tier and daily usage quotas.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            User profile
          </h2>
          <UserRound aria-hidden="true" className="h-4 w-4 text-zinc-500" />
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-3.5" onSubmit={onSaveProfile}>
            <StatusBanner
              icon={<UserRound aria-hidden="true" className="h-4 w-4" />}
              primary={
                account?.user.name ??
                sessionUser?.name ??
                (usesLocalTenant ? "Local user" : "Not signed in")
              }
              secondary={
                account?.user.email ??
                sessionUser?.email ??
                (usesLocalTenant ? tenantId : "Sign in to manage your profile")
              }
            />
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
              disabled={isLoading || !sessionUser || !profileName.trim()}
              type="submit"
              variant="outline"
            >
              Save profile
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            Runtime
          </h2>
          <ShieldCheck aria-hidden="true" className="h-4 w-4 text-zinc-500" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5 sm:col-span-2">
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
          <div className="divide-y divide-zinc-200 text-sm">
            <RuntimeRow
              label="Mode"
              value={usesLocalTenant ? "Local worker" : "Hosted worker"}
            />
            <RuntimeRow label="API" value={baseUrl || "Same-origin"} />
            <RuntimeRow
              label="Tenant source"
              value={
                usesLocalTenant ? "x-openmemory-user-id" : "Better Auth session"
              }
            />
          </div>
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            Personal workspace name
          </h2>
          <Building2 aria-hidden="true" className="h-4 w-4 text-zinc-500" />
        </CardHeader>
        <CardContent>
          <form
            className="flex max-w-xl flex-col gap-3.5"
            onSubmit={onRenameWorkspace}
          >
            <StatusBanner
              icon={<UsersRound aria-hidden="true" className="h-4 w-4" />}
              primary={
                account?.workspace.name ??
                (usesLocalTenant ? "Local workspace" : "Sign in required")
              }
              secondary={
                account
                  ? `Tenant ${account.workspace.tenantId}`
                  : usesLocalTenant
                    ? tenantId
                    : "Better Auth session creates your hosted workspace"
              }
            />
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
              type="submit"
            >
              Save workspace
            </Button>
          </form>
        </CardContent>
      </Card>

      {teamPanel}

      <Card className="admin-card min-w-0 overflow-hidden lg:col-span-2">
        <CardHeader className="flex-row items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-950">
            MCP client access
          </h2>
          <KeyRound aria-hidden="true" className="h-4 w-4 text-zinc-500" />
        </CardHeader>
        <CardContent>
          {connections.length === 0 ? (
            <div className="py-5 text-center">
              <h3 className="text-sm font-semibold text-zinc-950">
                No authorized clients
              </h3>
              <p className="mt-1 text-xs text-zinc-600">
                Connect an MCP client through the OAuth flow to manage issued
                grants here.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {connections.map((connection) => (
                <article
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-3.5"
                  key={connection.clientId}
                >
                  <div className="flex flex-wrap gap-1.5">
                    <Badge>{connection.name}</Badge>
                    {connection.scopes.map((scope) => (
                      <Badge key={scope} variant="outline">
                        {scope}
                      </Badge>
                    ))}
                  </div>
                  <pre className="context">{connection.clientId}</pre>
                  <div>
                    <Button
                      onClick={() => void onRevoke(connection.clientId)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Revoke
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="admin-card min-w-0 overflow-hidden border-red-200 lg:col-span-2">
        <Collapsible onOpenChange={setDeleteOpen} open={deleteOpen}>
          <CollapsibleTrigger asChild>
            <button
              className="flex min-h-14 w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-red-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Trash2
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-red-600"
                />
                <span className="text-base font-semibold tracking-tight text-zinc-950">
                  Delete account
                </span>
                <span
                  aria-label="Permanently deletes graph data, vectors, exports, sessions, OAuth grants, and user record"
                  className="inline-flex text-zinc-500"
                  title="Permanently deletes graph data, Vectorize entries, R2 exports, sessions, OAuth grants, workspace rows, and the user record."
                >
                  <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
              </span>
              <ChevronDown
                aria-hidden="true"
                className={
                  deleteOpen
                    ? "h-4 w-4 shrink-0 rotate-180 text-zinc-600 transition-transform"
                    : "h-4 w-4 shrink-0 text-zinc-600 transition-transform"
                }
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t border-red-100 px-5 pt-4 pb-5">
            <div className="flex flex-col gap-4">
              <StatusBanner
                icon={<ShieldCheck aria-hidden="true" className="h-4 w-4" />}
                primary={
                  account
                    ? `Deletes tenant ${account.workspace.tenantId}`
                    : "Hosted session required"
                }
                secondary="Permanent removal of all graph, vector, export, and auth records."
                tone="danger"
              />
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
                    type="submit"
                    variant="destructive"
                  >
                    <Trash2 aria-hidden="true" />
                    Delete account
                  </Button>
                  {lastAccountDeletion ? (
                    <span className="text-sm text-zinc-600">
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

function StatusBanner({
  icon,
  primary,
  secondary,
  tone = "default",
}: Readonly<{
  icon: ReactNode;
  primary: string;
  secondary: string;
  tone?: "default" | "danger";
}>) {
  return (
    <div className="flex min-w-0 items-center gap-3 py-1">
      <div
        className={
          tone === "danger"
            ? "flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-red-50 text-red-600"
            : "flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-blue-600"
        }
      >
        {icon}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <strong className="break-words text-sm font-semibold text-zinc-950">
          {primary}
        </strong>
        <small className="break-words text-xs text-zinc-600">{secondary}</small>
      </div>
    </div>
  );
}

function RuntimeRow({
  label,
  value,
}: Readonly<{ label: string; value: string }>) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)] sm:items-baseline sm:gap-3">
      <span className="text-xs font-medium text-zinc-600">{label}</span>
      <strong className="min-w-0 break-words text-xs font-semibold text-zinc-950 tabular-nums">
        {value}
      </strong>
    </div>
  );
}

export function buildLoginHref(apiUrl: string, redirectPath?: string) {
  const trimmed = cleanBaseUrl(apiUrl);
  const currentOrigin =
    typeof window !== "undefined" ? cleanBaseUrl(window.location.origin) : "";
  const base =
    !trimmed || (currentOrigin && trimmed === currentOrigin)
      ? "/login"
      : `${trimmed}/login`;
  if (
    !redirectPath ||
    !redirectPath.startsWith("/") ||
    /^\/[\\/]/.test(redirectPath) ||
    /[\r\n\t]/.test(redirectPath) ||
    redirectPath === "/"
  ) {
    return base;
  }
  return `${base}?redirect=${encodeURIComponent(redirectPath)}`;
}

function cleanBaseUrl(apiUrl: string) {
  return apiUrl.replace(/\/+$/, "");
}
