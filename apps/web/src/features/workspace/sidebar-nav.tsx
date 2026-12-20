import type { OperatorSession } from "@openmemory/client";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  Database,
  FileText,
  Network,
  Plug,
  ServerCog,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";
import { operatorKeys } from "../operator/operator-keys";

type NavTarget =
  | "/"
  | "/brain"
  | "/ingest"
  | "/lab"
  | "/connect"
  | "/operations"
  | "/settings"
  | "/operator";

type NavItem = {
  icon: ReactNode;
  label: string;
  /** Extra path prefixes (beyond `to`) that keep the item highlighted. */
  matchPrefixes?: readonly string[];
  to: NavTarget;
};

const NAV_GROUPS: ReadonlyArray<{ items: NavItem[]; label: string }> = [
  {
    label: "Memory",
    items: [
      {
        icon: <Database aria-hidden="true" />,
        label: "Memories",
        matchPrefixes: ["/memories/"],
        to: "/",
      },
      { icon: <Network aria-hidden="true" />, label: "Brain", to: "/brain" },
      { icon: <FileText aria-hidden="true" />, label: "Ingest", to: "/ingest" },
      {
        icon: <SlidersHorizontal aria-hidden="true" />,
        label: "Memory Lab",
        to: "/lab",
      },
    ],
  },
  {
    label: "Connect & Ops",
    items: [
      { icon: <Plug aria-hidden="true" />, label: "MCP Setup", to: "/connect" },
      {
        icon: <ServerCog aria-hidden="true" />,
        label: "Operations",
        to: "/operations",
      },
      {
        icon: <Settings aria-hidden="true" />,
        label: "Settings",
        to: "/settings",
      },
    ],
  },
];

const OPERATOR_ITEM: NavItem = {
  icon: <ShieldCheck aria-hidden="true" />,
  label: "Operator",
  to: "/operator",
};

const ICON_SIZING = "[&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0";
const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LINK_CLASSES = {
  collapsedActive: `mx-auto flex h-9 w-10 items-center justify-center rounded-md border border-border bg-background text-foreground shadow-xs transition-colors ${FOCUS_RING} ${ICON_SIZING}`,
  collapsedIdle: `mx-auto flex h-9 w-10 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground ${FOCUS_RING} ${ICON_SIZING}`,
  expandedActive: `flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md border border-border bg-background px-2.5 text-left text-[13.5px] font-semibold text-foreground shadow-xs transition-colors ${FOCUS_RING} ${ICON_SIZING} [&>svg]:text-foreground`,
  expandedIdle: `flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md border border-transparent px-2.5 text-left text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground ${FOCUS_RING} ${ICON_SIZING} [&>svg]:text-muted-foreground`,
};

function NavLink({
  collapsed,
  forceActive,
  item,
  onNavigate,
}: Readonly<{
  collapsed: boolean;
  forceActive: boolean;
  item: NavItem;
  onNavigate?: () => void;
}>) {
  const activeClass = collapsed
    ? LINK_CLASSES.collapsedActive
    : LINK_CLASSES.expandedActive;
  const idleClass = collapsed
    ? LINK_CLASSES.collapsedIdle
    : LINK_CLASSES.expandedIdle;
  return (
    <Link
      activeOptions={{ exact: item.to === "/", includeSearch: false }}
      activeProps={{ "aria-current": "page", className: activeClass }}
      aria-current={forceActive ? "page" : undefined}
      aria-label={collapsed ? item.label : undefined}
      className={forceActive ? activeClass : undefined}
      inactiveProps={forceActive ? undefined : { className: idleClass }}
      onClick={onNavigate}
      resetScroll
      title={item.label}
      to={item.to}
    >
      {item.icon}
      {collapsed ? null : (
        <span className="min-w-0 truncate">{item.label}</span>
      )}
    </Link>
  );
}

/** Shows the Operator link once an operator session resolved or on `/operator`. */
function useShowOperatorLink(pathname: string) {
  const { data } = useQuery<OperatorSession | null>({
    queryFn: skipToken,
    queryKey: operatorKeys.sessionProbe,
  });
  return pathname === "/operator" || Boolean(data);
}

export function SidebarNav({
  collapsed = false,
  onNavigate,
}: Readonly<{ collapsed?: boolean; onNavigate?: () => void }>) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const showOperator = useShowOperatorLink(pathname);
  return (
    <nav
      aria-label="Main navigation"
      className="flex w-full min-w-0 flex-col gap-3.5"
    >
      {NAV_GROUPS.map((group) => (
        <div className="flex min-w-0 flex-col gap-0.5" key={group.label}>
          {collapsed ? null : (
            <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {group.label}
            </div>
          )}
          {group.items.map((item) => (
            <NavLink
              collapsed={collapsed}
              forceActive={Boolean(
                item.matchPrefixes?.some((prefix) =>
                  pathname.startsWith(prefix),
                ),
              )}
              item={item}
              key={item.to}
              onNavigate={onNavigate}
            />
          ))}
          {showOperator && group.label === "Connect & Ops" ? (
            <NavLink
              collapsed={collapsed}
              forceActive={false}
              item={OPERATOR_ITEM}
              onNavigate={onNavigate}
            />
          ) : null}
        </div>
      ))}
    </nav>
  );
}
