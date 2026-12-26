import type { Sandbox } from "@openmemory/client";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InfoTooltip,
  OpenMemoryLogo,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@openmemory/ui";
import { Link } from "@tanstack/react-router";
import {
  ChevronsUpDown,
  Database,
  GitBranch,
  GitMerge,
  Plus,
  Trash2,
} from "lucide-react";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from "react";
import { useWorkspace } from "../workspace/workspace-context";
import {
  EMPTY_SANDBOXES,
  useActiveSandbox,
  useSandboxesQuery,
} from "./sandbox-queries";
import { useSwitchSandbox } from "./use-switch-sandbox";

const ForkSandboxDialog = lazy(() =>
  import("./sandbox-dialogs").then((module) => ({
    default: module.ForkSandboxDialog,
  })),
);
const PromoteSandboxDialog = lazy(() =>
  import("./sandbox-dialogs").then((module) => ({
    default: module.PromoteSandboxDialog,
  })),
);
const DeleteSandboxDialog = lazy(() =>
  import("./sandbox-dialogs").then((module) => ({
    default: module.DeleteSandboxDialog,
  })),
);

type SandboxDialog =
  | { kind: "fork" }
  | { kind: "promote"; sandbox: Sandbox }
  | { kind: "delete"; sandbox: Sandbox };

type SandboxDialogsValue = {
  openDialog: (dialog: SandboxDialog) => void;
};

const SandboxDialogsContext = createContext<SandboxDialogsValue | null>(null);

function useSandboxDialogs(): SandboxDialogsValue {
  const value = useContext(SandboxDialogsContext);
  if (!value) {
    throw new Error(
      "useSandboxDialogs must be used inside SandboxDialogsProvider.",
    );
  }
  return value;
}

/** Hosts the fork/promote/delete dialogs; their code loads on first open. */
export function SandboxDialogsProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [dialog, setDialog] = useState<SandboxDialog | null>(null);
  const value = useMemo(() => ({ openDialog: setDialog }), []);
  const onOpenChange = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  return (
    <SandboxDialogsContext.Provider value={value}>
      {children}
      {dialog ? (
        <Suspense fallback={null}>
          {dialog.kind === "fork" ? (
            <ForkSandboxDialog onOpenChange={onOpenChange} open />
          ) : dialog.kind === "promote" ? (
            <PromoteSandboxDialog
              onOpenChange={onOpenChange}
              open
              sandbox={dialog.sandbox}
            />
          ) : (
            <DeleteSandboxDialog
              onOpenChange={onOpenChange}
              open
              sandbox={dialog.sandbox}
            />
          )}
        </Suspense>
      ) : null}
    </SandboxDialogsContext.Provider>
  );
}

function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="brand-mark grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg"
    >
      <OpenMemoryLogo size={32} />
    </span>
  );
}

function BrandText({ detail }: Readonly<{ detail: string }>) {
  return (
    <span className="grid flex-1 text-left leading-tight">
      <span className="truncate font-semibold">OpenMemory</span>
      <span
        className="truncate text-xs text-muted-foreground"
        data-testid="active-graph-name"
      >
        {detail}
      </span>
    </span>
  );
}

const MAIN_VALUE = "main";

/**
 * Sidebar header graph switcher (shadcn sidebar-07 team switcher): Main, each
 * sandbox, fork, and promote/delete for the active sandbox.
 */
export function SandboxSwitcher() {
  const { canQueryTenant } = useWorkspace();
  const { isMobile, setOpenMobile } = useSidebar();
  const { openDialog } = useSandboxDialogs();
  const switchSandbox = useSwitchSandbox();
  const list = useSandboxesQuery().data;
  const sandboxes = list?.sandboxes ?? EMPTY_SANDBOXES;
  const { sandbox, sandboxId } = useActiveSandbox();

  if (!canQueryTenant) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild size="lg" tooltip="OpenMemory">
            <Link resetScroll to="/">
              <BrandMark />
              <BrandText detail="Memory for every agent" />
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const cap = list?.limits.maxSandboxes;
  const choose = (value: string) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    switchSandbox(value === MAIN_VALUE ? null : value);
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              aria-label="Switch graph"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              data-testid="sandbox-switcher"
              size="lg"
              tooltip={sandbox ? `Sandbox: ${sandbox.name}` : "Main"}
            >
              <BrandMark />
              <BrandText
                detail={
                  sandboxId ? `Sandbox · ${sandbox?.name ?? sandboxId}` : "Main"
                }
              />
              <ChevronsUpDown
                aria-hidden="true"
                className="ml-auto size-4 text-muted-foreground"
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-(--radix-dropdown-menu-trigger-width) min-w-60 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Graphs
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              onValueChange={choose}
              value={sandboxId ?? MAIN_VALUE}
            >
              <DropdownMenuRadioItem value={MAIN_VALUE}>
                <Database aria-hidden="true" />
                Main
              </DropdownMenuRadioItem>
              {sandboxes.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id}>
                  <GitBranch aria-hidden="true" />
                  <span className="truncate">{item.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {sandbox ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => openDialog({ kind: "promote", sandbox })}
                >
                  <GitMerge aria-hidden="true" />
                  Promote to Main…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => openDialog({ kind: "delete", sandbox })}
                  variant="destructive"
                >
                  <Trash2 aria-hidden="true" />
                  Delete sandbox…
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openDialog({ kind: "fork" })}>
              <Plus aria-hidden="true" />
              Fork to sandbox…
              {cap === undefined ? null : (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {sandboxes.length}/{cap}
                </span>
              )}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** Quiet strip under the header while a sandbox is active. */
export function SandboxBanner() {
  const { missing, sandbox, sandboxId } = useActiveSandbox();
  const { openDialog } = useSandboxDialogs();
  const switchSandbox = useSwitchSandbox();
  if (!sandboxId) {
    return null;
  }
  return (
    <div
      className="flex min-w-0 flex-1 basis-72 items-center gap-2 border-b border-border bg-muted/50 px-3 py-1 text-xs text-muted-foreground sm:px-6"
      data-testid="sandbox-banner"
      role="status"
    >
      <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {missing ? (
          "Sandbox not found"
        ) : (
          <>
            <span className="font-medium text-foreground">Sandbox</span> ·{" "}
            {sandbox?.name ?? sandboxId}
          </>
        )}
      </span>
      {missing ? null : (
        <InfoTooltip
          content="Reads and writes stay in this sandbox. Main changes only when you promote."
          label="About sandboxes"
        />
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {sandbox ? (
          <Button
            className="h-8 px-2 text-xs sm:h-7"
            onClick={() => openDialog({ kind: "promote", sandbox })}
            size="sm"
            type="button"
            variant="ghost"
          >
            <GitMerge aria-hidden="true" className="size-3.5" />
            Promote
          </Button>
        ) : null}
        <Button
          className="h-8 px-2 text-xs sm:h-7"
          onClick={() => switchSandbox(null)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {missing ? "Back to Main" : "Exit"}
        </Button>
      </span>
    </div>
  );
}
