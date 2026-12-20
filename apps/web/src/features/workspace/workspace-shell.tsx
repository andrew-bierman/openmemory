import type { Account } from "@openmemory/client";
import {
  Button,
  Separator,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { Github, LogIn, Plus, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { useStoredString } from "../../lib/stored-value";
import { safeGitHubIssueUrl } from "../../lib/urls";
import { useMediaQuery } from "../../lib/use-media-query";
import { MemoryPresetPill, useMemoryLabConfig } from "../../memory-lab-store";
import {
  SandboxBanner,
  SandboxDialogsProvider,
} from "../sandboxes/sandbox-controls";
import { AppSidebar } from "./app-sidebar";
import { ErrorBanner } from "./error-banner";
import {
  useAccountQuery,
  useWorkspaceBusy,
  useWorkspaceInvalidation,
} from "./queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
  useWorkspaceUi,
} from "./workspace-context";

const SIDEBAR_STORAGE_KEY = "openmemory:sidebar";
const readSidebarPreference = (stored: string | null) =>
  stored === "collapsed" || stored === "expanded" ? stored : "";

/**
 * Sidebar expanded/collapsed preference persisted through `lib/storage`.
 * Without a stored choice, laptops and up start expanded and tablets start
 * collapsed to icons so content keeps its width.
 */
function useSidebarOpenState() {
  const [stored, setStored] = useStoredString(
    SIDEBAR_STORAGE_KEY,
    readSidebarPreference,
  );
  const isWide = useMediaQuery("(min-width: 1024px)", true);
  const open = stored ? stored === "expanded" : isWide;
  const setOpen = useCallback(
    (next: boolean) => setStored(next ? "expanded" : "collapsed"),
    [setStored],
  );
  return [open, setOpen] as const;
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
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-900 sm:px-6 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
      role="status"
    >
      <StatusDot tone="warn" />
      <span className="tabular-nums">
        {account.plan === "pro" ? "Pro" : "Free"} limit ·{" "}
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
    <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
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
          <Plus aria-hidden="true" className="size-4" />
          <span>Remember</span>
        </Button>
      ) : null}
      {requiresHostedSignIn ? (
        <Button asChild className="h-10 sm:h-8" size="sm">
          <a href={loginHref}>
            <LogIn aria-hidden="true" />
            Sign in
          </a>
        </Button>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            aria-label="Refresh"
            className="size-10 sm:size-8"
            disabled={busy}
            onClick={() => void refresh()}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RefreshCw
              aria-hidden="true"
              className={busy ? "size-4 animate-spin" : "size-4"}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Refresh data</TooltipContent>
      </Tooltip>
    </div>
  );
}

function WorkspaceHeader() {
  const title = useActiveTitle();
  return (
    <header className="sticky top-0 z-30 w-full min-w-0 border-b border-border bg-background/95 backdrop-blur">
      <div className="flex h-14 min-w-0 items-center gap-2 px-3 sm:px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator className="mr-1 h-4" orientation="vertical" />
        <h1
          className="m-0 min-w-0 truncate text-base font-semibold tracking-tight text-foreground"
          data-testid="active-view-title"
        >
          {title}
        </h1>
        <HeaderActions />
      </div>
      <SandboxBanner />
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
    <section
      aria-labelledby="hosted-signin-title"
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
      data-testid="hosted-signin-banner"
    >
      <div className="flex min-w-0 items-center gap-3">
        <StatusDot tone="idle" />
        <div className="grid min-w-0 gap-0.5">
          <h2
            className="text-sm font-semibold tracking-tight text-foreground"
            id="hosted-signin-title"
          >
            Sign in to OpenMemory
          </h2>
          <p className="text-xs text-muted-foreground">
            Free tier · 250 memories · MCP OAuth
          </p>
        </div>
      </div>
      <Button asChild className="h-10 sm:h-9">
        <a href={loginHref}>
          <Github aria-hidden="true" />
          Sign in with GitHub or email
        </a>
      </Button>
    </section>
  );
}

function WorkspaceErrorBanner() {
  const { error } = useWorkspaceFeedback();
  return error ? <ErrorBanner message={error} /> : null;
}

/**
 * shadcn sidebar shell: icon-collapsible sidebar (a Sheet on mobile), sticky
 * header, and routed content. The document is the only vertical scroller.
 */
export function WorkspaceShell({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [open, setOpen] = useSidebarOpenState();
  return (
    <SidebarProvider onOpenChange={setOpen} open={open}>
      <SandboxDialogsProvider>
        <AppSidebar />
        <SidebarInset>
          <WorkspaceHeader />
          <main className="mx-auto flex w-full max-w-[1440px] min-w-0 flex-col gap-4 px-3 pt-4 pb-8 sm:px-6 sm:pt-5">
            <HostedSignInBanner />
            <WorkspaceErrorBanner />
            {children}
          </main>
        </SidebarInset>
      </SandboxDialogsProvider>
    </SidebarProvider>
  );
}
