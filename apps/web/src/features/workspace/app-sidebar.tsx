import type { OperatorSession } from "@openmemory/client";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@openmemory/ui";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  Database,
  FileText,
  FlaskConical,
  History,
  Network,
  Plug,
  Search,
  ServerCog,
  Settings,
  ShieldCheck,
} from "lucide-react";
import type { ComponentType } from "react";
import { operatorKeys } from "../operator/operator-keys";
import { SandboxSwitcher } from "../sandboxes/sandbox-controls";
import { useCommandPalette } from "./command-palette";
import { NavUser } from "./nav-user";

type NavTarget =
  | "/"
  | "/brain"
  | "/ingest"
  | "/lab"
  | "/connect"
  | "/history"
  | "/operations"
  | "/settings"
  | "/operator";

type NavItem = {
  icon: ComponentType<{ "aria-hidden"?: boolean }>;
  label: string;
  /** Extra path prefixes (beyond `to`) that keep the item highlighted. */
  matchPrefixes?: readonly string[];
  to: NavTarget;
};

const WORKSPACE_ITEMS: readonly NavItem[] = [
  {
    icon: Database,
    label: "Memories",
    matchPrefixes: ["/memories/"],
    to: "/",
  },
  { icon: Network, label: "Brain", to: "/brain" },
  { icon: FileText, label: "Ingest", to: "/ingest" },
  { icon: FlaskConical, label: "Lab", to: "/lab" },
  { icon: Plug, label: "Connect", to: "/connect" },
];

const MANAGE_ITEMS: readonly NavItem[] = [
  { icon: History, label: "History", to: "/history" },
  { icon: ServerCog, label: "Operations", to: "/operations" },
  { icon: Settings, label: "Settings", to: "/settings" },
];

const OPERATOR_ITEM: NavItem = {
  icon: ShieldCheck,
  label: "Operator",
  to: "/operator",
};

function isItemActive(item: NavItem, pathname: string) {
  if (item.to === "/") {
    return (
      pathname === "/" ||
      Boolean(item.matchPrefixes?.some((prefix) => pathname.startsWith(prefix)))
    );
  }
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/** Shows the Operator link once an operator session resolved or on `/operator`. */
function useShowOperatorLink(pathname: string) {
  const { data } = useQuery<OperatorSession | null>({
    queryFn: skipToken,
    queryKey: operatorKeys.sessionProbe,
  });
  return pathname === "/operator" || Boolean(data);
}

function NavGroup({
  items,
  label,
  pathname,
}: Readonly<{ items: readonly NavItem[]; label: string; pathname: string }>) {
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => {
            const active = isItemActive(item, pathname);
            const Icon = item.icon;
            return (
              <SidebarMenuItem key={item.to}>
                <SidebarMenuButton
                  asChild
                  isActive={active}
                  tooltip={item.label}
                >
                  <Link
                    activeOptions={{ exact: true, includeSearch: false }}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      if (isMobile) {
                        setOpenMobile(false);
                      }
                    }}
                    resetScroll
                    to={item.to}
                  >
                    <Icon aria-hidden />
                    <span>{item.label}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** Opens the command palette, the fastest way into the memories. */
function PaletteTrigger() {
  const { openPalette } = useCommandPalette();
  return (
    <SidebarMenuButton
      className="w-full"
      onClick={openPalette}
      tooltip="Search memories (⌘K / Ctrl+K)"
      type="button"
    >
      <Search aria-hidden />
      <span>Search</span>
    </SidebarMenuButton>
  );
}

/** shadcn sidebar-07 style workspace navigation, collapsible to icons. */
export function AppSidebar() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const showOperator = useShowOperatorLink(pathname);
  const manageItems = showOperator
    ? [...MANAGE_ITEMS, OPERATOR_ITEM]
    : MANAGE_ITEMS;
  return (
    <Sidebar aria-label="Workspace sidebar" collapsible="icon">
      <SidebarHeader>
        <PaletteTrigger />
        <SandboxSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main navigation" className="contents">
          <NavGroup
            items={WORKSPACE_ITEMS}
            label="Workspace"
            pathname={pathname}
          />
          <NavGroup items={manageItems} label="Manage" pathname={pathname} />
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
