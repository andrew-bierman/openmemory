import type { Account } from "@openmemory/client";
import { Badge, Button } from "@openmemory/ui";
import { LogIn, LogOut, UserRound } from "lucide-react";
import { useState } from "react";
import { buildLoginHref, safeAvatarUrl, safeGitHubIssueUrl } from "./lib/urls";

function getInitials(name?: string, email?: string): string {
  const source = (name || "").trim();
  if (source) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0] ?? ""}${parts.at(-1)?.[0] ?? ""}`.toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }
  const local = (email || "").split("@")[0]?.trim() ?? "";
  if (local) {
    return local.slice(0, 2).toUpperCase();
  }
  return "";
}

export type AuthUser = {
  id: string;
  email: string;
  name?: string;
  image?: string | null;
};

export function UserAvatar({
  email,
  image,
  name,
  size = "sm",
}: Readonly<{
  email?: string;
  image?: string | null;
  name?: string;
  size?: "sm" | "md" | "lg";
}>) {
  const safeSrc = safeAvatarUrl(image);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgFailed = safeSrc != null && failedSrc === safeSrc;

  const sizeClass =
    size === "lg"
      ? "h-10 w-10 text-sm"
      : size === "md"
        ? "h-8 w-8 text-xs"
        : "h-7 w-7 text-[11px]";
  const initials = getInitials(name, email);

  if (safeSrc && !imgFailed) {
    return (
      <img
        alt={name || email || "User avatar"}
        className={`${sizeClass} shrink-0 rounded-full border border-border object-cover`}
        onError={() => setFailedSrc(safeSrc)}
        referrerPolicy="no-referrer"
        src={safeSrc}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full border border-border bg-muted font-semibold text-foreground`}
    >
      {initials ? (
        initials
      ) : (
        <UserRound className="h-3.5 w-3.5 text-muted-foreground" />
      )}
    </div>
  );
}

type AccountStatusProps = Readonly<{
  account?: Account | null;
  apiUrl: string;
  collapsed?: boolean;
  loginRedirect?: string;
  sessionUser: AuthUser | null;
  tenantId: string;
  usesLocalTenant: boolean;
  onSignOut: () => Promise<void>;
}>;

export function AccountStatus(props: AccountStatusProps) {
  return props.collapsed ? (
    <CollapsedAccountStatus {...props} />
  ) : (
    <ExpandedAccountStatus {...props} />
  );
}

function getAccountLabels({
  account,
  sessionUser,
  tenantId,
  usesLocalTenant,
}: AccountStatusProps) {
  const identityLabel = sessionUser ? sessionUser.email : "Not signed in";
  if (!sessionUser) {
    return {
      identityLabel,
      secondaryLabel: usesLocalTenant ? tenantId : "GitHub or email",
    };
  }
  return {
    identityLabel,
    secondaryLabel: account?.limits
      ? `${account.usage?.activeMemories ?? 0}/${account.limits.maxMemories} memories`
      : "Signed in",
  };
}

function CollapsedAccountStatus(props: AccountStatusProps) {
  const { account, apiUrl, loginRedirect, onSignOut, sessionUser } = props;
  const { identityLabel } = getAccountLabels(props);
  return (
    <div
      className="flex flex-col items-center gap-1.5 rounded-lg border border-border bg-card p-1.5"
      title={identityLabel}
    >
      <UserAvatar
        email={sessionUser?.email}
        image={sessionUser?.image}
        name={account?.user.name ?? sessionUser?.name}
        size="sm"
      />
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
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          href={buildLoginHref(apiUrl, loginRedirect)}
          title="Sign in"
        >
          <LogIn aria-hidden="true" className="h-4 w-4" />
        </a>
      )}
    </div>
  );
}

function ExpandedAccountStatus(props: AccountStatusProps) {
  const { account, sessionUser } = props;
  const plan = account?.plan;
  const { identityLabel, secondaryLabel } = getAccountLabels(props);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-2.5 shadow-xs">
      <div className="account-summary flex min-w-0 items-center gap-2">
        <UserAvatar
          email={sessionUser?.email}
          image={sessionUser?.image}
          name={account?.user.name ?? sessionUser?.name}
          size="md"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <strong
              className="block min-w-0 truncate text-xs font-semibold text-foreground"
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
            className="block min-w-0 truncate text-[11px] text-muted-foreground tabular-nums"
            title={secondaryLabel}
          >
            {secondaryLabel}
          </small>
        </span>
      </div>
      <AccountStatusActions {...props} />
    </div>
  );
}

function AccountStatusActions({
  account,
  apiUrl,
  loginRedirect,
  onSignOut,
  sessionUser,
  usesLocalTenant,
}: AccountStatusProps) {
  const upgradeUrl = safeGitHubIssueUrl(account?.limitRequestUrl);
  if (sessionUser) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        {upgradeUrl && account?.plan !== "pro" ? (
          <a
            className="truncate text-[11px] font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            href={upgradeUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Upgrade on GitHub
          </a>
        ) : null}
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
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <a
        className={
          usesLocalTenant
            ? "inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            : "inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        }
        href={buildLoginHref(apiUrl, loginRedirect)}
      >
        <LogIn aria-hidden="true" className="h-3.5 w-3.5" />
        Sign in
      </a>
    </div>
  );
}
