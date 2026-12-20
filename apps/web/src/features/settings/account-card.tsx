import type { Account } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  InfoTooltip,
  Input,
  Label,
  Separator,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { type FormEvent, useState } from "react";
import { UserAvatar } from "../../admin-components";
import { useSignOut } from "../workspace/auth-actions";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

const SIGN_IN_LINK_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

function useAccountMutation(mutationFn: (name: string) => Promise<unknown>) {
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateAccount } = useWorkspaceInvalidation();
  return useMutation({
    mutationFn,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateAccount,
  });
}

/**
 * Single-field name form. The draft stays `null` until the user types, so
 * the input follows the server value without mirroring it into state.
 */
function NameForm({
  disabled,
  heading,
  id,
  label,
  mutationFn,
  primary,
  serverValue,
  submitLabel,
  tooltip,
}: Readonly<{
  disabled: boolean;
  heading: string;
  id: string;
  label: string;
  mutationFn: (name: string) => Promise<unknown>;
  primary?: boolean;
  serverValue: string;
  submitLabel: string;
  tooltip?: { content: string; label: string };
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const mutation = useAccountMutation(mutationFn);
  const value = draft ?? serverValue;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = value.trim() || serverValue;
    if (!nextName || mutation.isPending) {
      return;
    }
    mutation.mutate(nextName, { onSuccess: () => setDraft(null) });
  }
  return (
    <form className="flex min-w-0 flex-col gap-2.5" onSubmit={submit}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">
          {heading}
        </h3>
        {tooltip ? (
          <InfoTooltip content={tooltip.content} label={tooltip.label} />
        ) : null}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input
          disabled={disabled}
          id={id}
          onChange={(event) => setDraft(event.target.value)}
          value={value}
        />
      </div>
      <Button
        className="w-fit"
        disabled={mutation.isPending || disabled || !value.trim()}
        size="sm"
        type="submit"
        variant={primary ? "default" : "outline"}
      >
        {submitLabel}
      </Button>
    </form>
  );
}

function getIdentityLines(
  account: Account | null,
  sessionUser: ReturnType<typeof useWorkspace>["sessionUser"],
  usesLocalTenant: boolean,
  tenantId: string,
) {
  const displayName =
    account?.user.name ??
    sessionUser?.name ??
    (usesLocalTenant ? "Local user" : "Not signed in");
  if (sessionUser) {
    const workspace = account?.workspace.name
      ? ` · ${account.workspace.name}`
      : "";
    return { displayName, subline: `${sessionUser.email}${workspace}` };
  }
  return {
    displayName,
    subline: usesLocalTenant
      ? `Header tenant for local development · ${tenantId}`
      : "Sign in with GitHub or email",
  };
}

export function AccountCard({
  account,
}: Readonly<{ account: Account | null }>) {
  const { api, loginHref, sessionUser, tenantId, usesLocalTenant } =
    useWorkspace();
  const { isSigningOut, signOut } = useSignOut();
  const { displayName, subline } = getIdentityLines(
    account,
    sessionUser,
    usesLocalTenant,
    tenantId,
  );
  const statusLabel = sessionUser
    ? "Signed in"
    : usesLocalTenant
      ? "Local mode"
      : "Signed out";

  return (
    <Card className="admin-card min-w-0 overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Account
          </h2>
          <Badge variant={sessionUser ? "default" : "outline"}>
            {statusLabel}
          </Badge>
        </div>
        {sessionUser ? (
          <Button
            disabled={isSigningOut}
            onClick={() => void signOut()}
            size="sm"
            type="button"
            variant="outline"
          >
            <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
            Sign out
          </Button>
        ) : (
          <a className={SIGN_IN_LINK_CLASS} href={loginHref}>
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
              {subline}
            </small>
          </div>
        </div>
        <Separator />
        <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
          <NameForm
            disabled={!sessionUser}
            heading="User profile"
            id="profile-name"
            label="Display name"
            mutationFn={api.updateAccountProfile}
            serverValue={account?.user.name ?? sessionUser?.name ?? ""}
            submitLabel="Save profile"
          />
          <NameForm
            disabled={!sessionUser}
            heading="Personal workspace name"
            id="workspace-name"
            label="Workspace name"
            mutationFn={api.renameWorkspace}
            primary
            serverValue={
              account?.workspace.name ??
              (usesLocalTenant ? "Local workspace" : "")
            }
            submitLabel="Save workspace"
            tooltip={
              account
                ? {
                    content: `Tenant ID: ${account.workspace.tenantId}`,
                    label: "Workspace tenant ID",
                  }
                : undefined
            }
          />
        </div>
      </CardContent>
    </Card>
  );
}
