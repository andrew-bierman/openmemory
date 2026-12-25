import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@openmemory/ui";
import { Link } from "@tanstack/react-router";
import {
  ChevronsUpDown,
  ExternalLink,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  PlugZap,
  Settings,
  Sun,
} from "lucide-react";
import { useState } from "react";
import { UserAvatar } from "../../admin-components";
import { type ThemePreference, useTheme } from "../../lib/theme";
import { safeGitHubIssueUrl } from "../../lib/urls";
import { useSignOut } from "./auth-actions";
import { LocalConnectionDialog } from "./local-connection";
import { PendingValue } from "./pending-value";
import { useAccountQuery } from "./queries";
import { useIsSessionResolving } from "./use-load-state";
import { useWorkspace } from "./workspace-context";

const THEME_OPTIONS: ReadonlyArray<{
  icon: typeof Sun;
  label: string;
  value: ThemePreference;
}> = [
  { icon: Sun, label: "Light", value: "light" },
  { icon: Moon, label: "Dark", value: "dark" },
  { icon: Monitor, label: "System", value: "system" },
];

function isThemePreference(value: string): value is ThemePreference {
  return THEME_OPTIONS.some((option) => option.value === value);
}

function useIdentity() {
  const { sessionUser, tenantId, usesLocalTenant } = useWorkspace();
  const account = useAccountQuery().data ?? null;
  const isResolving = useIsSessionResolving();
  const name =
    account?.user.name ??
    sessionUser?.name ??
    (sessionUser
      ? sessionUser.email.split("@")[0]
      : usesLocalTenant
        ? "Local workspace"
        : "Guest");
  const detail = sessionUser
    ? sessionUser.email
    : usesLocalTenant
      ? `Tenant ${tenantId}`
      : "Not signed in";
  const plan = account?.plan ? (account.plan === "pro" ? "Pro" : "Free") : null;
  const usage =
    account?.limits && account.usage
      ? `${account.usage.activeMemories} / ${account.limits.maxMemories} memories`
      : null;
  return {
    account,
    detail,
    image: sessionUser?.image,
    isResolving,
    email: sessionUser?.email,
    name,
    plan,
    usage,
  };
}

function IdentityBlock({
  identity,
}: Readonly<{ identity: ReturnType<typeof useIdentity> }>) {
  const state = identity.isResolving ? "loading" : "ready";
  return (
    <>
      <UserAvatar
        email={identity.email}
        image={identity.image}
        name={identity.isResolving ? undefined : identity.name}
        size="md"
      />
      <span className="grid min-w-0 flex-1 text-left text-sm leading-tight">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">
            <PendingValue className="w-20" state={state}>
              {identity.name}
            </PendingValue>
          </span>
          {identity.plan ? (
            <Badge
              className="shrink-0 px-1.5 py-0 text-[10px]"
              variant={identity.plan === "Pro" ? "default" : "secondary"}
            >
              {identity.plan}
            </Badge>
          ) : null}
        </span>
        <span
          className="truncate text-xs text-muted-foreground"
          data-testid="nav-user-detail"
        >
          <PendingValue className="w-28" state={state}>
            {identity.detail}
          </PendingValue>
        </span>
      </span>
    </>
  );
}

/** Sidebar footer account menu: identity, plan, theme, settings, sign-out. */
export function NavUser() {
  const { loginHref, sessionUser, usesLocalTenant } = useWorkspace();
  const identity = useIdentity();
  const { signOut } = useSignOut();
  const { isMobile, setOpenMobile } = useSidebar();
  const { preference, setPreference } = useTheme();
  const [connectionOpen, setConnectionOpen] = useState(false);
  const upgradeUrl = safeGitHubIssueUrl(identity.account?.limitRequestUrl);
  const closeMobile = () => setOpenMobile(false);

  return (
    <SidebarMenu>
      {!sessionUser && !usesLocalTenant && !identity.isResolving ? (
        <SidebarMenuItem>
          <SidebarMenuButton asChild tooltip="Sign in" variant="outline">
            <a href={loginHref}>
              <LogIn aria-hidden="true" />
              <span>Sign in</span>
            </a>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : null}
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              aria-label="Account menu"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              data-testid="nav-user"
              size="lg"
            >
              <IdentityBlock identity={identity} />
              <ChevronsUpDown
                aria-hidden="true"
                className="ml-auto size-4 text-muted-foreground"
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-(--radix-dropdown-menu-trigger-width) min-w-60 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5">
                <IdentityBlock identity={identity} />
              </div>
              {identity.usage ? (
                <p className="px-1 pb-1 text-xs text-muted-foreground tabular-nums">
                  {identity.usage}
                </p>
              ) : null}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link onClick={closeMobile} resetScroll to="/settings">
                  <Settings aria-hidden="true" />
                  Settings
                </Link>
              </DropdownMenuItem>
              {usesLocalTenant ? (
                <DropdownMenuItem onSelect={() => setConnectionOpen(true)}>
                  <PlugZap aria-hidden="true" />
                  Local connection
                </DropdownMenuItem>
              ) : null}
              {upgradeUrl && identity.plan !== "Pro" ? (
                <DropdownMenuItem asChild>
                  <a
                    href={upgradeUrl}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    <ExternalLink aria-hidden="true" />
                    Upgrade on GitHub
                  </a>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Theme
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              onValueChange={(value) => {
                if (isThemePreference(value)) {
                  setPreference(value);
                }
              }}
              value={preference}
            >
              {THEME_OPTIONS.map(({ icon: Icon, label, value }) => (
                <DropdownMenuRadioItem key={value} value={value}>
                  <Icon aria-hidden="true" />
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {sessionUser ? (
              <DropdownMenuItem onSelect={() => void signOut()}>
                <LogOut aria-hidden="true" />
                Sign out
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem asChild>
                <a href={loginHref}>
                  <LogIn aria-hidden="true" />
                  Sign in
                </a>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {usesLocalTenant ? (
          <LocalConnectionDialog
            onOpenChange={setConnectionOpen}
            open={connectionOpen}
          />
        ) : null}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
