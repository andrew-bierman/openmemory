import type {
  createOpenMemoryClient,
  Memory,
  SharedMemoryPage,
  TeamInvitation,
  TeamMember,
  TeamWorkspace,
} from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  InfoTooltip,
  Input,
  Label,
  NativeSelect,
  Separator,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { formatTimelineStamp } from "./brain-graph-model";
import {
  EMPTY_MEMBERS,
  EMPTY_SHARED_PAGE,
  EMPTY_TEAMS,
  formatTeamError,
  resolveSelectedTeamId,
  teamKeys,
} from "./team-query-keys";

type Api = ReturnType<typeof createOpenMemoryClient>;

function AcceptInvitationForm({
  busy,
  onAccept,
}: Readonly<{
  busy: boolean;
  onAccept: (invitationId: string, token: string) => Promise<void>;
}>) {
  const form = useForm({
    defaultValues: { invitationId: "", token: "" },
    onSubmit: async ({ formApi, value }) => {
      const id = value.invitationId.trim();
      const secret = value.token.trim();
      if (!id || !secret || busy) return;
      try {
        await onAccept(id, secret);
        formApi.reset();
      } catch {
        // Error surfaced by parent mutation state.
      }
    },
  });

  return (
    <form
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <h3 className="text-xs font-semibold text-foreground">
          Accept an invitation
        </h3>
        <InfoTooltip
          content="Enter the invitation ID and secret shared by your teammate."
          label="How invitations work"
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <form.Field name="invitationId">
          {(field) => (
            <div className="grid gap-1">
              <Label htmlFor="accept-invitation">Invitation ID</Label>
              <Input
                autoComplete="off"
                id="accept-invitation"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                value={field.state.value}
              />
            </div>
          )}
        </form.Field>
        <form.Field name="token">
          {(field) => (
            <div className="grid gap-1">
              <Label htmlFor="accept-token">Invitation secret</Label>
              <Input
                autoComplete="off"
                id="accept-token"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                type="password"
                value={field.state.value}
              />
            </div>
          )}
        </form.Field>
      </div>
      <form.Subscribe
        selector={(state) => ({
          canSubmit:
            Boolean(state.values.invitationId.trim()) &&
            Boolean(state.values.token.trim()),
          isSubmitting: state.isSubmitting,
        })}
      >
        {({ canSubmit, isSubmitting }) => (
          <Button
            className="w-fit"
            disabled={busy || isSubmitting || !canSubmit}
            size="sm"
            type="submit"
            variant="outline"
          >
            Accept invitation
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

export function TeamPanel({
  api,
  userId,
  memories,
  onLoadMoreMemories,
}: {
  api: Api;
  userId: string;
  /** Loaded pages of active memories (newest first). */
  memories: Memory[];
  /** Loads the next page of shareable memories; absent on the last page. */
  onLoadMoreMemories?: () => void;
}) {
  const queryClient = useQueryClient();
  const [selectedOverride, setSelectedOverride] = useState("");
  const [acceptError, setAcceptError] = useState("");

  const teamsQuery = useQuery({
    queryFn: () => api.listWorkspaces(),
    queryKey: teamKeys.workspaces(userId),
    refetchOnWindowFocus: "always",
    retry: false,
    staleTime: 0,
  });

  const acceptInvitationMutation = useMutation({
    mutationFn: ({ id, secret }: { id: string; secret: string }) =>
      api.acceptTeamInvitation(id, secret),
    onError: (err) => setAcceptError(formatTeamError(err)),
    onMutate: () => setAcceptError(""),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: teamKeys.workspaces(userId),
      });
    },
  });

  const teams = teamsQuery.isError
    ? EMPTY_TEAMS
    : (teamsQuery.data ?? EMPTY_TEAMS);
  const selected = resolveSelectedTeamId(teams, selectedOverride);
  const error =
    acceptError || (teamsQuery.error ? formatTeamError(teamsQuery.error) : "");
  const team = teams.find((item) => item.id === selected);

  return (
    <Card
      aria-label="Team sharing"
      className="admin-card flex min-w-0 flex-col gap-4 overflow-hidden p-5 lg:col-span-2"
      role="region"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Teams &amp; shared memories
          </h2>
          <InfoTooltip
            content="Personal memories stay private. Selecting a team changes only this shared view."
            label="Team privacy info"
          />
        </div>
      </div>

      {error ? (
        <p
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {/* Teams reload on focus and after every change; only a failure needs a hand. */}
      {teamsQuery.isError ? (
        <Button
          className="w-fit"
          onClick={() => void teamsQuery.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry loading teams
        </Button>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor="team-selector">Team</Label>
          <NativeSelect
            id="team-selector"
            onChange={(event) => setSelectedOverride(event.target.value)}
            value={selected}
          >
            <option value="">Choose a team</option>
            {teams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.role}
              </option>
            ))}
          </NativeSelect>
        </div>

        <AcceptInvitationForm
          busy={acceptInvitationMutation.isPending}
          onAccept={async (id, secret) => {
            await acceptInvitationMutation.mutateAsync({ id, secret });
          }}
        />
      </div>

      {team ? (
        <>
          <Separator />
          <TeamDetails
            api={api}
            key={`${team.id}:${team.memberId}:${team.role}`}
            memories={memories}
            onLoadMoreMemories={onLoadMoreMemories}
            team={team}
            userId={userId}
          />
        </>
      ) : null}
    </Card>
  );
}

function EmptyShares({
  failed,
  loaded,
}: Readonly<{ failed: boolean; loaded: boolean }>) {
  if (failed && !loaded) {
    return null;
  }
  return (
    <p className="text-xs text-muted-foreground">
      {loaded ? "No shared memories on this page." : "Loading shared memories…"}
    </p>
  );
}

/** Shares reload on focus and after each change; only a failure needs this. */
function RetryShares({
  disabled,
  onRetry,
  visible,
}: Readonly<{ disabled: boolean; onRetry: () => void; visible: boolean }>) {
  return visible ? (
    <Button
      className="w-fit"
      disabled={disabled}
      onClick={onRetry}
      size="sm"
      type="button"
      variant="outline"
    >
      Retry loading shared memories
    </Button>
  ) : null;
}

function TeamMembersSection({
  busy,
  loaded,
  members,
  onChangeRole,
  onRemoveMember,
  team,
}: Readonly<{
  busy: boolean;
  loaded: boolean;
  members: TeamMember[];
  onChangeRole: (memberId: string, role: "admin" | "member") => void;
  onRemoveMember: (memberId: string) => void;
  team: TeamWorkspace;
}>) {
  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Members ({loaded ? members.length : "—"})
      </h3>
      <div className="grid min-w-0 gap-2">
        {members.map((member) => (
          <article
            className="member-row grid min-w-0 grid-cols-1 items-center gap-2.5 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
            key={member.id}
          >
            <div className="grid min-w-0 gap-0.5">
              <strong className="wrap-anywhere text-xs font-semibold text-foreground">
                {member.name ||
                  member.email ||
                  member.userId ||
                  "Pending invitation"}
              </strong>
              <small className="wrap-anywhere text-xs text-muted-foreground">
                {member.email} · {member.role} · {member.status}
              </small>
            </div>
            {team.role === "owner" &&
              member.role !== "owner" &&
              member.status === "active" && (
                <NativeSelect
                  aria-label={`Role for ${member.email || member.userId}`}
                  className="h-8 w-full sm:w-28"
                  disabled={busy}
                  onChange={(event) => {
                    const next =
                      event.target.value === "admin" ? "admin" : "member";
                    onChangeRole(member.id, next);
                  }}
                  value={member.role}
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </NativeSelect>
              )}
            {member.role !== "owner" &&
              (team.role === "owner" ||
                (team.role === "admin" && member.role === "member")) && (
                <Button
                  className="w-fit"
                  disabled={busy}
                  onClick={() => onRemoveMember(member.id)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Remove {member.email || member.name || "member"}
                </Button>
              )}
          </article>
        ))}
      </div>
    </div>
  );
}

function TeamInviteForm({
  busy,
  onInvite,
  teamRole,
}: Readonly<{
  busy: boolean;
  onInvite: (email: string, role: "admin" | "member") => Promise<void>;
  teamRole: TeamWorkspace["role"];
}>) {
  const form = useForm({
    defaultValues: { email: "", role: "member" as "admin" | "member" },
    onSubmit: async ({ formApi, value }) => {
      const email = value.email.trim();
      if (!email || busy) return;
      try {
        await onInvite(email, value.role);
        formApi.setFieldValue("email", "");
      } catch {
        // Error surfaced by parent mutation state.
      }
    },
  });

  return (
    <form
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <h3 className="text-xs font-semibold text-foreground">
        Invite a teammate
      </h3>
      <form.Field name="email">
        {(field) => (
          <div className="grid gap-1.5">
            <Label htmlFor="team-member-email">Member email</Label>
            <Input
              id="team-member-email"
              name={field.name}
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              required
              type="email"
              value={field.state.value}
            />
          </div>
        )}
      </form.Field>
      {teamRole === "owner" ? (
        <form.Field name="role">
          {(field) => (
            <div className="grid gap-1.5">
              <Label htmlFor="team-member-role">Invitation role</Label>
              <NativeSelect
                id="team-member-role"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) =>
                  field.handleChange(
                    event.target.value === "admin" ? "admin" : "member",
                  )
                }
                value={field.state.value}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </NativeSelect>
            </div>
          )}
        </form.Field>
      ) : null}
      <form.Subscribe
        selector={(state) => ({
          canSubmit: Boolean(state.values.email.trim()),
          isSubmitting: state.isSubmitting,
        })}
      >
        {({ canSubmit, isSubmitting }) => (
          <Button
            className="w-fit"
            disabled={busy || isSubmitting || !canSubmit}
            size="sm"
            type="submit"
          >
            Create invitation
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

function ShareMemoryForm({
  busy,
  eligible,
  onLoadMoreMemories,
  onShare,
  teamName,
}: Readonly<{
  busy: boolean;
  eligible: Memory[];
  onLoadMoreMemories?: () => void;
  onShare: (memoryId: string, requestId: string) => Promise<void>;
  teamName: string;
}>) {
  const intent = useRef<{ memoryId: string; requestId: string } | null>(null);
  const form = useForm({
    defaultValues: { memoryId: "" },
    onSubmit: async ({ formApi, value }) => {
      const selected = eligible.find((memory) => memory.id === value.memoryId);
      if (!selected || busy) return;
      if (!intent.current || intent.current.memoryId !== selected.id) {
        intent.current = {
          memoryId: selected.id,
          requestId: crypto.randomUUID(),
        };
      }
      try {
        await onShare(intent.current.memoryId, intent.current.requestId);
        intent.current = null;
        formApi.reset();
      } catch {
        // Retain intent.current so retrying reuses the same requestId.
      }
    },
  });

  return (
    <form
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <h3 className="text-xs font-semibold text-foreground">
          Share one of your memories
        </h3>
        <InfoTooltip
          content={`Owner: you. Shares only the selected snapshot read-only with ${teamName}. New edits stay private.`}
          label="Memory sharing scope"
        />
      </div>
      <form.Field name="memoryId">
        {(field) => {
          const selectedMemory = eligible.find(
            (memory) => memory.id === field.state.value,
          );
          return (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="share-memory">Your active memory version</Label>
                <NativeSelect
                  disabled={busy}
                  id="share-memory"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                    intent.current = null;
                  }}
                  value={field.state.value}
                >
                  <option value="">Choose a memory to share</option>
                  {eligible.map((memory) => (
                    <option key={memory.id} value={memory.id}>
                      {memory.content.slice(0, 80)} · {memory.id}
                    </option>
                  ))}
                </NativeSelect>
                {onLoadMoreMemories ? (
                  <Button
                    className="w-fit"
                    disabled={busy}
                    onClick={onLoadMoreMemories}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Load more memories
                  </Button>
                ) : null}
              </div>
              {selectedMemory ? (
                <div className="rounded-md border border-border bg-muted/50 p-2.5 text-xs">
                  <p className="line-clamp-2 font-medium text-foreground">
                    {selectedMemory.content}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {selectedMemory.type}
                    {selectedMemory.tags.length > 0
                      ? ` · ${selectedMemory.tags.join(", ")}`
                      : ""}
                  </p>
                </div>
              ) : null}
              <Button
                className="w-fit"
                disabled={busy || !selectedMemory}
                size="sm"
                type="submit"
              >
                Share selected version read-only
              </Button>
            </>
          );
        }}
      </form.Field>
    </form>
  );
}

function TeamInvitationBanner({
  busy,
  invitation,
  onDismiss,
  onRevoke,
}: Readonly<{
  busy: boolean;
  invitation: TeamInvitation;
  onDismiss: () => void;
  onRevoke: () => void;
}>) {
  return (
    <section
      aria-label="New invitation"
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/20"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          Copy &amp; deliver privately (shown once)
        </span>
        <span className="text-[11px] text-muted-foreground">
          Expires {formatTimelineStamp(invitation.expiresAt)}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="new-invitation-id">New invitation ID</Label>
          <Input
            id="new-invitation-id"
            readOnly
            value={invitation.invitationId}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="new-invitation-secret">New invitation secret</Label>
          <Input id="new-invitation-secret" readOnly value={invitation.token} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onDismiss} size="sm" type="button" variant="outline">
          Dismiss secret
        </Button>
        <Button
          disabled={busy}
          onClick={onRevoke}
          size="sm"
          type="button"
          variant="outline"
        >
          Revoke invitation
        </Button>
      </div>
    </section>
  );
}

function SharedMemoriesSection({
  busy,
  error,
  loaded,
  onNextPage,
  onRevokeShare,
  onSearch,
  ownerLabel,
  page,
  userId,
}: Readonly<{
  busy: boolean;
  error: string;
  loaded: boolean;
  onNextPage: (cursor: string) => void;
  onRevokeShare: (shareId: string) => void;
  onSearch: (query: string) => void;
  ownerLabel: (ownerUserId: string) => string;
  page: SharedMemoryPage;
  userId: string;
}>) {
  const searchForm = useForm({
    defaultValues: { query: "" },
    onSubmit: ({ value }) => {
      onSearch(value.query.trim());
    },
  });

  return (
    <>
      <form
        className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void searchForm.handleSubmit();
        }}
      >
        <searchForm.Field name="query">
          {(field) => (
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="shared-search">Search shared memories</Label>
              <Input
                id="shared-search"
                maxLength={500}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="Filter shared snapshots on this page"
                value={field.state.value}
              />
            </div>
          )}
        </searchForm.Field>
        <Button disabled={busy} size="sm" type="submit" variant="outline">
          Search shared
        </Button>
      </form>

      <section
        aria-label="Shared memory results"
        className="flex min-w-0 flex-col gap-2"
      >
        {page.items.map((memory) => (
          <article
            className="memory flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3.5"
            key={memory.shareId}
          >
            <p className="m-0 wrap-anywhere text-sm text-foreground">
              {memory.content}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="secondary">{memory.type}</Badge>
                {memory.tags.map((tag) => (
                  <Badge key={tag} variant="outline">
                    {tag}
                  </Badge>
                ))}
                <span className="break-all">
                  Owner {ownerLabel(memory.ownerUserId)} · Read-only
                </span>
              </div>
              {memory.ownerUserId === userId ? (
                <Button
                  disabled={busy}
                  onClick={() => onRevokeShare(memory.shareId)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Revoke share
                </Button>
              ) : null}
            </div>
          </article>
        ))}
        {page.items.length === 0 ? (
          <EmptyShares failed={Boolean(error)} loaded={loaded} />
        ) : null}
      </section>

      {page.nextCursor ? (
        <Button
          className="w-fit"
          disabled={busy}
          onClick={() => {
            if (page.nextCursor) onNextPage(page.nextCursor);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Next shared page
        </Button>
      ) : null}
    </>
  );
}

function DeleteTeamForm({
  busy,
  onDelete,
  teamName,
}: Readonly<{
  busy: boolean;
  onDelete: (confirmation: string) => Promise<void>;
  teamName: string;
}>) {
  const form = useForm({
    defaultValues: { confirmation: "" },
    onSubmit: async ({ value }) => {
      if (busy || value.confirmation !== teamName) return;
      try {
        await onDelete(value.confirmation);
      } catch {
        // Error surfaced by parent mutation state.
      }
    },
  });

  return (
    <form
      className="flex flex-col gap-2.5 rounded-lg border border-red-200 bg-red-50/40 p-3.5 dark:border-red-900/60 dark:bg-red-950/20"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <h3 className="text-xs font-semibold text-foreground">Delete team</h3>
        <InfoTooltip
          content="Removes this team, its memberships, and shares. Personal memories remain intact."
          label="Delete team impact"
        />
      </div>
      <form.Field name="confirmation">
        {(field) => (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="delete-team-name">Confirm team name</Label>
              <Input
                id="delete-team-name"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder={teamName}
                value={field.state.value}
              />
            </div>
            <Button
              disabled={busy || field.state.value !== teamName}
              size="sm"
              type="submit"
              variant="destructive"
            >
              Delete team
            </Button>
          </div>
        )}
      </form.Field>
    </form>
  );
}

function useTeamDetailsController(api: Api, userId: string, teamId: string) {
  const queryClient = useQueryClient();
  const [searchState, setSearchState] = useState<{
    cursor: string | undefined;
    query: string;
  }>({ cursor: undefined, query: "" });
  const [invitation, setInvitation] = useState<TeamInvitation | null>(null);
  const [actionError, setActionError] = useState("");

  const membersQuery = useQuery({
    gcTime: 0,
    queryFn: () => api.listTeamMembers(teamId),
    queryKey: teamKeys.members(userId, teamId),
    refetchOnWindowFocus: "always",
    retry: false,
    staleTime: 0,
  });

  const sharedQuery = useQuery({
    gcTime: 0,
    queryFn: () =>
      searchState.query
        ? api.searchSharedMemories(teamId, {
            cursor: searchState.cursor,
            q: searchState.query,
          })
        : api.listSharedMemories(teamId, { cursor: searchState.cursor }),
    queryKey: teamKeys.shared(
      userId,
      teamId,
      searchState.query,
      searchState.cursor,
    ),
    refetchOnWindowFocus: "always",
    retry: false,
    staleTime: 0,
  });

  const actionMutation = useMutation({
    mutationFn: (request: {
      action: () => Promise<void>;
      scope?: "team" | "workspaces";
    }) => request.action(),
    onError: (err) => {
      setInvitation(null);
      setActionError(formatTeamError(err));
    },
    onMutate: () => setActionError(""),
    onSuccess: async (_data, request) => {
      if (request.scope === "workspaces") {
        await queryClient.invalidateQueries({
          queryKey: teamKeys.workspaces(userId),
        });
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: teamKeys.members(userId, teamId),
        }),
        queryClient.invalidateQueries({
          queryKey: teamKeys.sharedPrefix(userId, teamId),
        }),
      ]);
    },
  });

  const run = async (
    action: () => Promise<void>,
    scope: "team" | "workspaces" = "team",
  ) => {
    if (actionMutation.isPending) return;
    await actionMutation.mutateAsync({ action, scope });
  };

  const fire = (
    action: () => Promise<void>,
    scope: "team" | "workspaces" = "team",
  ) => {
    if (actionMutation.isPending) return;
    actionMutation.mutate({ action, scope });
  };

  const hasQueryError = membersQuery.isError || sharedQuery.isError;
  const loaded = membersQuery.isSuccess && sharedQuery.isSuccess;
  const queryError = membersQuery.error ?? sharedQuery.error;

  const retry = async () => {
    setActionError("");
    await Promise.all([membersQuery.refetch(), sharedQuery.refetch()]);
  };

  const search = (query: string) => {
    setActionError("");
    if (query === searchState.query && searchState.cursor === undefined) {
      void sharedQuery.refetch();
      return;
    }
    setSearchState({ cursor: undefined, query });
  };

  const nextPage = (cursor: string) => {
    setActionError("");
    setSearchState((previous) => ({ ...previous, cursor }));
  };

  return {
    busy: actionMutation.isPending,
    error: actionError || (queryError ? formatTeamError(queryError) : ""),
    fire,
    invitation: hasQueryError ? null : invitation,
    loaded,
    members: hasQueryError
      ? EMPTY_MEMBERS
      : (membersQuery.data ?? EMPTY_MEMBERS),
    nextPage,
    page: hasQueryError
      ? EMPTY_SHARED_PAGE
      : (sharedQuery.data ?? EMPTY_SHARED_PAGE),
    retry,
    run,
    search,
    setInvitation,
  };
}

function TeamDetails({
  api,
  team,
  userId,
  memories,
  onLoadMoreMemories,
}: {
  api: Api;
  team: TeamWorkspace;
  userId: string;
  memories: Memory[];
  onLoadMoreMemories?: () => void;
}) {
  const {
    busy,
    error,
    fire,
    invitation,
    loaded,
    members,
    nextPage,
    page,
    retry,
    run,
    search,
    setInvitation,
  } = useTeamDetailsController(api, userId, team.id);

  const eligible = memories.filter(
    (memory) => memory.status === "active" && memory.isLatest,
  );
  // Uses only the member list this viewer already received; members without
  // the admin role get no email addresses from the API.
  const ownerLabel = (ownerUserId: string) => {
    if (ownerUserId === userId) return "you";
    const owner = members.find((member) => member.userId === ownerUserId);
    return owner?.name || owner?.email || "unnamed teammate";
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 wrap-anywhere text-sm font-semibold text-foreground">
            {team.name}
          </h3>
          <Badge variant="secondary">{team.role}</Badge>
          <span className="text-xs text-muted-foreground">
            Read-only shares
          </span>
        </div>
      </div>

      {error ? (
        <p
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <RetryShares
        disabled={busy}
        onRetry={() => void retry()}
        visible={Boolean(error) && !loaded}
      />

      <TeamMembersSection
        busy={busy}
        loaded={loaded}
        members={members}
        onChangeRole={(memberId, nextRole) =>
          fire(async () => {
            await api.setTeamMemberRole(team.id, memberId, nextRole);
          })
        }
        onRemoveMember={(memberId) =>
          fire(async () => {
            await api.removeTeamMember(team.id, memberId);
          })
        }
        team={team}
      />

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        {team.role !== "member" ? (
          <TeamInviteForm
            busy={busy}
            onInvite={async (email, role) => {
              await run(async () => {
                setInvitation(null);
                const next = await api.inviteTeamMember(team.id, {
                  email,
                  role,
                });
                setInvitation(next);
              });
            }}
            teamRole={team.role}
          />
        ) : null}

        <ShareMemoryForm
          busy={busy}
          eligible={eligible}
          onLoadMoreMemories={onLoadMoreMemories}
          onShare={async (memoryId, requestId) => {
            await run(async () => {
              await api.shareMemory(team.id, { memoryId, requestId });
            });
          }}
          teamName={team.name}
        />
      </div>

      {invitation ? (
        <TeamInvitationBanner
          busy={busy}
          invitation={invitation}
          onDismiss={() => setInvitation(null)}
          onRevoke={() =>
            fire(async () => {
              await api.revokeTeamInvitation(team.id, invitation.invitationId);
              setInvitation(null);
            })
          }
        />
      ) : null}

      <SharedMemoriesSection
        busy={busy}
        error={error}
        loaded={loaded}
        onNextPage={nextPage}
        onRevokeShare={(shareId) =>
          fire(async () => {
            await api.revokeSharedMemory(team.id, shareId);
          })
        }
        onSearch={search}
        ownerLabel={ownerLabel}
        page={page}
        userId={userId}
      />

      {team.role !== "owner" ? (
        <Button
          className="w-fit"
          disabled={busy}
          onClick={() =>
            fire(async () => {
              await api.removeTeamMember(team.id, team.memberId);
            }, "workspaces")
          }
          size="sm"
          type="button"
          variant="outline"
        >
          Leave team
        </Button>
      ) : (
        <DeleteTeamForm
          busy={busy}
          onDelete={async (confirmation) => {
            await run(async () => {
              await api.deleteWorkspace(team.id, confirmation);
            }, "workspaces");
          }}
          teamName={team.name}
        />
      )}
    </div>
  );
}
