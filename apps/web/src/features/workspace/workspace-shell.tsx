import type { Account } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  OpenMemoryLogo,
} from "@openmemory/ui";
import { useMatches, useNavigate } from "@tanstack/react-router";
import {
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Sun,
} from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { AccountStatus } from "../../admin-components";
import { useTheme } from "../../lib/theme";
import { safeGitHubIssueUrl } from "../../lib/urls";
import { MemoryPresetPill, useMemoryLabConfig } from "../../memory-lab-store";
import { useSignOut } from "./auth-actions";
import { ErrorBanner } from "./error-banner";
import { LocalConnectionCollapsible } from "./local-connection";
import {
  useAccountQuery,
  useWorkspaceBusy,
  useWorkspaceInvalidation,
} from "./queries";
import { SidebarNav } from "./sidebar-nav";
import {
  useWorkspace,
  useWorkspaceFeedback,
  useWorkspaceUi,
} from "./workspace-context";

const PRIMARY_LINK_CLASS =
  "inline-flex items-center justify-center rounded-md bg-primary font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

function BrandMark() {
  return (
    <div
      aria-label="OpenMemory logo"
      className="brand-mark grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-lg shadow-xs"
    >
      <OpenMemoryLogo size={32} />
    </div>
  );
}

function SidebarAccount({
  collapsed,
  showLocalConnection,
}: Readonly<{ collapsed?: boolean; showLocalConnection: boolean }>) {
  const workspace = useWorkspace();
  const account = useAccountQuery().data ?? null;
  const { signOut } = useSignOut();
  return (
    <div className="mt-auto flex w-full min-w-0 flex-col gap-2 border-t border-border pt-2.5">
      {workspace.usesLocalTenant && showLocalConnection ? (
        <LocalConnectionCollapsible />
      ) : null}
      <AccountStatus
        account={account}
        apiUrl={workspace.apiBaseUrl}
        collapsed={collapsed}
        loginRedirect={workspace.currentRedirectPath}
        onSignOut={signOut}
        sessionUser={workspace.sessionUser}
        tenantId={workspace.tenantId}
        usesLocalTenant={workspace.usesLocalTenant}
      />
    </div>
  );
}

function DesktopSidebar({
  mobileNavOpen,
}: Readonly<{ mobileNavOpen: boolean }>) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <aside
      aria-label="Workspace sidebar"
      className={
        collapsed
          ? "sidebar hidden shrink-0 flex-col items-center gap-3 overflow-y-auto overflow-x-hidden border-r border-border bg-sidebar px-2.5 py-3 transition-[width] duration-150 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-16"
          : "sidebar hidden shrink-0 flex-col gap-3 overflow-y-auto overflow-x-hidden border-r border-border bg-sidebar p-3 transition-[width] duration-150 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-60"
      }
    >
      <div
        className={
          collapsed
            ? "flex w-full flex-col items-center gap-1.5"
            : "flex min-h-9 w-full min-w-0 items-center justify-between gap-2"
        }
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandMark />
          {collapsed ? null : (
            <span className="truncate text-[15px] font-bold tracking-tight text-foreground">
              OpenMemory
            </span>
          )}
        </div>
        <Button
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => setCollapsed((previous) => !previous)}
          size="icon"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          type="button"
          variant="ghost"
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" className="h-4 w-4" />
          ) : (
            <PanelLeftClose aria-hidden="true" className="h-4 w-4" />
          )}
        </Button>
      </div>
      <SidebarNav collapsed={collapsed} />
      <SidebarAccount
        collapsed={collapsed}
        showLocalConnection={!collapsed && !mobileNavOpen}
      />
    </aside>
  );
}

function MobileNav({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex flex-col gap-3 overflow-y-auto p-3.5"
        side="left"
      >
        <DialogTitle className="sr-only">Navigation</DialogTitle>
        <DialogDescription className="sr-only">
          Switch OpenMemory workspace views and manage your account.
        </DialogDescription>
        <div className="flex min-h-9 items-center gap-2.5 pr-8">
          <BrandMark />
          <span className="truncate text-[15px] font-bold tracking-tight text-foreground">
            OpenMemory
          </span>
        </div>
        <SidebarNav onNavigate={close} />
        <SidebarAccount showLocalConnection />
      </DialogContent>
    </Dialog>
  );
}

function useActiveTitle() {
  return useMatches({
    select: (matches) => {
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const title = matches[index]?.staticData?.title;
        if (title) {
          return title;
        }
      }
      return "OpenMemory";
    },
  });
}

function isNearQuotaLimit(account: Account | null) {
  const limits = account?.limits;
  const usage = account?.usage;
  if (!limits || !usage) {
    return false;
  }
  const near = (used: number, limit: number) =>
    limit > 0 && used / limit >= 0.8;
  return (
    near(usage.activeMemories, limits.maxMemories) ||
    near(usage.dailyWrites, limits.dailyWrites) ||
    near(usage.dailyRecalls, limits.dailyRecalls)
  );
}

function QuotaBanner() {
  const account = useAccountQuery().data ?? null;
  if (!account?.limits || !account.usage || !isNearQuotaLimit(account)) {
    return null;
  }
  const upgradeHref = safeGitHubIssueUrl(account.limitRequestUrl);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200 sm:px-6">
      <span className="tabular-nums">
        Approaching {account.plan === "pro" ? "Pro" : "Free"} tier limit ·{" "}
        {account.usage.activeMemories}/{account.limits.maxMemories} memories ·{" "}
        {account.usage.dailyWrites}/{account.limits.dailyWrites} writes
      </span>
      {upgradeHref ? (
        <a
          className="font-medium underline underline-offset-4"
          href={upgradeHref}
          rel="noopener noreferrer"
          target="_blank"
        >
          Request higher limits
        </a>
      ) : null}
    </div>
  );
}

function ThemeToggle() {
  const { resolvedTheme, toggleTheme } = useTheme();
  return (
    <Button
      aria-label="Toggle theme"
      className="h-10 w-10 shrink-0 sm:h-8 sm:w-8"
      onClick={toggleTheme}
      size="icon"
      title={
        resolvedTheme === "dark"
          ? "Switch to light mode"
          : "Switch to dark mode"
      }
      type="button"
      variant="ghost"
    >
      {resolvedTheme === "dark" ? (
        <Sun aria-hidden="true" className="h-4 w-4" />
      ) : (
        <Moon aria-hidden="true" className="h-4 w-4" />
      )}
    </Button>
  );
}

function HeaderActions() {
  const { canQueryTenant, loginHref, requiresHostedSignIn } = useWorkspace();
  const { setError, reportError } = useWorkspaceFeedback();
  const { openCapture } = useWorkspaceUi();
  const memoryLab = useMemoryLabConfig();
  const navigate = useNavigate();
  const busy = useWorkspaceBusy();
  const { invalidateAll } = useWorkspaceInvalidation();
  const refresh = useCallback(async () => {
    setError(null);
    try {
      await invalidateAll();
    } catch (caught) {
      reportError(caught);
    }
  }, [invalidateAll, reportError, setError]);
  const openLab = useCallback(() => {
    void navigate({ resetScroll: true, to: "/lab" });
  }, [navigate]);

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
      <MemoryPresetPill
        config={memoryLab.config}
        onOpenLab={openLab}
        onSelectPreset={memoryLab.selectPreset}
      />
      {canQueryTenant ? (
        <Button
          className="h-10 sm:h-8"
          onClick={openCapture}
          size="sm"
          type="button"
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          <span>Remember</span>
        </Button>
      ) : null}
      {requiresHostedSignIn ? (
        <a
          className={`${PRIMARY_LINK_CLASS} h-10 px-3 text-xs sm:h-8`}
          href={loginHref}
        >
          Sign in
        </a>
      ) : null}
      <Button
        aria-label="Refresh"
        className="h-10 w-10 px-0 sm:h-8 sm:w-auto sm:px-2.5"
        disabled={busy}
        onClick={() => void refresh()}
        size="sm"
        type="button"
        variant="outline"
      >
        <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
        <span className="sr-only sm:not-sr-only">Refresh</span>
      </Button>
      <ThemeToggle />
    </div>
  );
}

function WorkspaceHeader({ onOpenNav }: Readonly<{ onOpenNav: () => void }>) {
  const title = useActiveTitle();
  return (
    <header className="sticky top-0 z-30 w-full min-w-0 border-b border-border bg-background/95 backdrop-blur">
      <div className="flex min-h-14 min-w-0 items-center justify-between gap-2 px-3 py-2 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            aria-label="Open navigation"
            className="h-10 w-10 shrink-0 lg:hidden"
            onClick={onOpenNav}
            size="icon"
            type="button"
            variant="ghost"
          >
            <Menu aria-hidden="true" className="h-5 w-5" />
          </Button>
          <h1
            className="m-0 truncate text-lg font-semibold tracking-tight text-foreground"
            data-testid="active-view-title"
          >
            {title}
          </h1>
        </div>
        <HeaderActions />
      </div>
      <QuotaBanner />
    </header>
  );
}

function HostedSignInBanner() {
  const { loginHref, requiresHostedSignIn } = useWorkspace();
  if (!requiresHostedSignIn) {
    return null;
  }
  return (
    <Card
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4"
      data-testid="hosted-signin-banner"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            Sign in to OpenMemory
          </h2>
          <Badge variant="secondary">GitHub or email</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Free tier · 250 memories · MCP OAuth
        </p>
      </div>
      <a
        className={`${PRIMARY_LINK_CLASS} h-9 shrink-0 px-4 text-sm`}
        href={loginHref}
      >
        Sign in with GitHub or email
      </a>
    </Card>
  );
}

function WorkspaceErrorBanner() {
  const { error } = useWorkspaceFeedback();
  return error ? <ErrorBanner message={error} /> : null;
}

/** Sidebar, mobile drawer, sticky header, and the routed page content. */
export function WorkspaceShell({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const openNav = useCallback(() => setMobileNavOpen(true), []);
  return (
    <div className="flex min-h-dvh w-full max-w-full bg-background text-foreground">
      <DesktopSidebar mobileNavOpen={mobileNavOpen} />
      <MobileNav onOpenChange={setMobileNavOpen} open={mobileNavOpen} />
      <div className="flex min-w-0 flex-1 flex-col bg-background">
        <WorkspaceHeader onOpenNav={openNav} />
        <main className="mx-auto flex w-full max-w-[1440px] min-w-0 flex-col gap-4 px-3 pt-4 pb-8 sm:px-6 sm:pt-5">
          <HostedSignInBanner />
          <WorkspaceErrorBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
