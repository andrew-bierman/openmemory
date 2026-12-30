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
  Skeleton,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { memo } from "react";
import { UserAvatar } from "../../admin-components";
import { firstFieldError } from "../../lib/form-errors";
import { useSignOut } from "../workspace/auth-actions";
import { CopyTextButton } from "../workspace/copy-text-button";
import { PendingValue } from "../workspace/pending-value";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useIsSessionResolving } from "../workspace/use-load-state";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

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

/** Matches the API's `t.String({ minLength: 1, maxLength: 120 })` body. */
const NAME_MAX_LENGTH = 120;

function validateName(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Enter a name.";
  }
  return trimmed.length > NAME_MAX_LENGTH
    ? `Use ${NAME_MAX_LENGTH} characters or fewer.`
    : undefined;
}

/**
 * Single-field name form on TanStack Form. The field stays `null` until the
 * user types, so the input follows the server value without mirroring it.
 */
const NameForm = memo(function NameForm({
  copyValue,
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
  copyValue?: { label: string; text: string };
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
  const mutation = useAccountMutation(mutationFn);
  const form = useForm({
    defaultValues: { name: null as string | null },
    onSubmit: async ({ formApi, value }) => {
      const nextName = (value.name ?? serverValue).trim();
      if (!nextName || mutation.isPending) {
        return;
      }
      try {
        await mutation.mutateAsync(nextName);
        formApi.reset();
      } catch {
        // Reported through onError.
      }
    },
  });
  return (
    <form
      className="flex min-w-0 flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">
          {heading}
        </h3>
        <div className="flex items-center gap-1">
          {copyValue ? (
            <CopyTextButton label={copyValue.label} text={copyValue.text} />
          ) : null}
          {tooltip ? (
            <InfoTooltip content={tooltip.content} label={tooltip.label} />
          ) : null}
        </div>
      </div>
      <form.Field
        name="name"
        validators={{
          onChange: ({ value }) =>
            value === null ? undefined : validateName(value),
        }}
      >
        {(field) => {
          const value = field.state.value ?? serverValue;
          const error = firstFieldError(field.state.meta.errors);
          return (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor={id}>{label}</Label>
                <Input
                  aria-invalid={error ? true : undefined}
                  className="h-10 sm:h-9"
                  disabled={disabled}
                  id={id}
                  maxLength={NAME_MAX_LENGTH}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  value={value}
                />
                {error ? (
                  <p className="m-0 text-xs text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
              </div>
              <Button
                className="h-10 w-fit sm:h-8"
                disabled={
                  mutation.isPending ||
                  disabled ||
                  Boolean(error) ||
                  !value.trim()
                }
                size="sm"
                type="submit"
                variant={primary ? "default" : "outline"}
              >
                {submitLabel}
              </Button>
            </>
          );
        }}
      </form.Field>
    </form>
  );
});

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

export const AccountCard = memo(function AccountCard({
  account,
}: Readonly<{ account: Account | null }>) {
  const { api, loginHref, sessionUser, tenantId, usesLocalTenant } =
    useWorkspace();
  const { isSigningOut, signOut } = useSignOut();
  const isResolving = useIsSessionResolving();
  const sessionState = isResolving ? "loading" : "ready";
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
            <PendingValue className="w-14" state={sessionState}>
              {statusLabel}
            </PendingValue>
          </Badge>
        </div>
        {isResolving ? (
          <Skeleton aria-hidden="true" className="h-8 w-20" />
        ) : sessionUser ? (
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
          <Button asChild size="sm">
            <a href={loginHref}>Sign in</a>
          </Button>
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
              <PendingValue className="w-28" state={sessionState}>
                {displayName}
              </PendingValue>
            </strong>
            <small className="break-words text-xs text-muted-foreground">
              <PendingValue className="w-40" state={sessionState}>
                {subline}
              </PendingValue>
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
            copyValue={
              account
                ? {
                    label: "Copy workspace tenant ID",
                    text: account.workspace.tenantId,
                  }
                : undefined
            }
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
});
