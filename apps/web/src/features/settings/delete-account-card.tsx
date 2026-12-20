import type { Account, AccountDeletionResult } from "@openmemory/client";
import {
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  InfoTooltip,
  Input,
  Label,
} from "@openmemory/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ShieldCheck, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { clearWorkspaceSession } from "../workspace/auth-actions";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

function matches(input: string, expected: string | undefined) {
  return (
    expected !== undefined &&
    input.trim().toLowerCase() === expected.trim().toLowerCase()
  );
}

function useDeleteAccount(onDeleted: (result: AccountDeletionResult) => void) {
  const { apiBaseUrl, mainApi, setToken } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: mainApi.deleteAccount,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: async (result) => {
      onDeleted(result);
      setToken("");
      await clearWorkspaceSession(queryClient, apiBaseUrl);
    },
  });
}

function DeleteAccountForm({ account }: Readonly<{ account: Account | null }>) {
  const { sessionUser } = useWorkspace();
  const [confirmEmail, setConfirmEmail] = useState("");
  const [confirmTenantId, setConfirmTenantId] = useState("");
  const [lastDeletion, setLastDeletion] =
    useState<AccountDeletionResult | null>(null);
  const deletion = useDeleteAccount((result) => {
    setLastDeletion(result);
    setConfirmEmail("");
    setConfirmTenantId("");
  });
  const canDelete =
    Boolean(account && sessionUser) &&
    matches(confirmEmail, account?.user.email) &&
    matches(confirmTenantId, account?.workspace.tenantId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !canDelete || deletion.isPending) {
      return;
    }
    deletion.mutate({ confirmEmail, confirmTenantId });
  }

  return (
    <form className="flex flex-col gap-3.5" onSubmit={submit}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="delete-email">Confirm email</Label>
          <Input
            disabled={!account || deletion.isPending}
            id="delete-email"
            onChange={(event) => setConfirmEmail(event.target.value)}
            placeholder={account?.user.email ?? "you@example.com"}
            type="email"
            value={confirmEmail}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="delete-tenant">Confirm tenant id</Label>
          <Input
            disabled={!account || deletion.isPending}
            id="delete-tenant"
            onChange={(event) => setConfirmTenantId(event.target.value)}
            placeholder={account?.workspace.tenantId ?? "tenant id"}
            value={confirmTenantId}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={deletion.isPending || !canDelete}
          size="sm"
          type="submit"
          variant="destructive"
        >
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
          Delete account
        </Button>
        {lastDeletion ? (
          <span className="text-xs text-muted-foreground">
            Deleted {lastDeletion.graph.memoriesDeleted} memories and{" "}
            {lastDeletion.graph.exports.deleted} R2 exports
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function DeleteAccountCard({
  account,
}: Readonly<{ account: Account | null }>) {
  return (
    <Card className="admin-card min-w-0 overflow-hidden border-red-200 dark:border-red-900/60 lg:col-span-2">
      <Collapsible>
        <div className="flex min-h-12 w-full items-center justify-between gap-2 pr-5">
          <CollapsibleTrigger asChild>
            <Button
              className="group h-auto min-h-12 flex-1 justify-start gap-2.5 rounded-none px-5 py-3 text-left whitespace-normal hover:bg-red-50/40 focus-visible:ring-red-600 dark:hover:bg-red-950/30"
              type="button"
              variant="ghost"
            >
              <Trash2
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
              />
              <span className="text-sm font-semibold tracking-tight text-foreground">
                Delete account
              </span>
              <ChevronDown
                aria-hidden="true"
                className="ml-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <InfoTooltip
            content="Permanently deletes graph data, Vectorize entries, R2 exports, sessions, OAuth grants, and user record."
            label="Account deletion impact"
          />
        </div>
        <CollapsibleContent className="border-t border-red-200/70 dark:border-red-900/50 px-5 pt-4 pb-5">
          <div className="flex flex-col gap-4">
            <div className="flex min-w-0 items-center gap-3 rounded-lg border border-red-200 bg-red-50/60 px-3.5 py-2.5 dark:border-red-900/60 dark:bg-red-950/30">
              <ShieldCheck
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
              />
              <span className="min-w-0 break-words text-xs font-medium text-red-900 dark:text-red-200">
                {account
                  ? `Permanent removal of tenant ${account.workspace.tenantId}`
                  : "Hosted session required"}
              </span>
            </div>
            <DeleteAccountForm account={account} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
