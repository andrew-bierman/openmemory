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
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

type Api = ReturnType<typeof createOpenMemoryClient>;
const emptyPage: SharedMemoryPage = { items: [], ranking: "page-local" };
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Team request failed. Try again.";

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
  const [teams, setTeams] = useState<TeamWorkspace[]>([]);
  const [selected, setSelected] = useState("");
  const [invitationId, setInvitationId] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const epoch = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++epoch.current;
    setError("");
    setLoadFailed(false);
    try {
      const result = await api.listWorkspaces();
      if (request !== epoch.current) return;
      setTeams(result);
      setSelected((previous) =>
        result.some((team) => team.id === previous)
          ? previous
          : (result[0]?.id ?? ""),
      );
    } catch (error) {
      if (request === epoch.current) {
        setTeams([]);
        setError(message(error));
        setLoadFailed(true);
      }
    }
  }, [api]);
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      ++epoch.current;
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);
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
      {loadFailed ? (
        <Button
          className="w-fit"
          onClick={() => void refresh()}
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
            onChange={(event) => setSelected(event.target.value)}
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

        <form
          className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            try {
              await api.acceptTeamInvitation(invitationId.trim(), token.trim());
              setToken("");
              setInvitationId("");
              await refresh();
            } catch (error) {
              setError(message(error));
            } finally {
              setBusy(false);
            }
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
            <div className="grid gap-1">
              <Label htmlFor="accept-invitation">Invitation ID</Label>
              <Input
                autoComplete="off"
                id="accept-invitation"
                onChange={(event) => setInvitationId(event.target.value)}
                value={invitationId}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="accept-token">Invitation secret</Label>
              <Input
                autoComplete="off"
                id="accept-token"
                onChange={(event) => setToken(event.target.value)}
                type="password"
                value={token}
              />
            </div>
          </div>
          <Button
            className="w-fit"
            disabled={busy || !invitationId.trim() || !token.trim()}
            size="sm"
            type="submit"
            variant="outline"
          >
            Accept invitation
          </Button>
        </form>
      </div>

      {team ? (
        <>
          <Separator />
          <TeamDetails
            api={api}
            key={`${team.id}:${team.memberId}:${team.role}`}
            memories={memories}
            onLoadMoreMemories={onLoadMoreMemories}
            onMembershipChange={refresh}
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

function TeamDetails({
  api,
  team,
  userId,
  memories,
  onLoadMoreMemories,
  onMembershipChange,
}: {
  api: Api;
  team: TeamWorkspace;
  userId: string;
  memories: Memory[];
  onLoadMoreMemories?: () => void;
  onMembershipChange: () => Promise<void>;
}) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [page, setPage] = useState(emptyPage);
  /** False until members and shares resolve, so counts never flash `0`. */
  const [loaded, setLoaded] = useState(false);
  const activeCursor = useRef<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [invitation, setInvitation] = useState<TeamInvitation | null>(null);
  const [memoryId, setMemoryId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const intent = useRef<{ memoryId: string; requestId: string } | null>(null);
  const epoch = useRef(0);
  const mounted = useRef(true);
  const eligible = memories.filter(
    (memory) => memory.status === "active" && memory.isLatest,
  );
  const selectedMemory = eligible.find((memory) => memory.id === memoryId);
  // Uses only the member list this viewer already received; members without
  // the admin role get no email addresses from the API.
  const ownerLabel = (ownerUserId: string) => {
    if (ownerUserId === userId) return "you";
    const owner = members.find((member) => member.userId === ownerUserId);
    return owner?.name || owner?.email || "unnamed teammate";
  };
  const refresh = useCallback(
    async (q = "", cursor?: string, options?: { background: boolean }) => {
      const request = ++epoch.current;
      // Focus refetches keep the current rows on screen until new ones land.
      if (!options?.background) {
        setPage(emptyPage);
        setMembers([]);
        setLoaded(false);
      }
      const [nextMembers, result] = await Promise.all([
        api.listTeamMembers(team.id),
        q
          ? api.searchSharedMemories(team.id, { q, cursor })
          : api.listSharedMemories(team.id, { cursor }),
      ]);
      if (!mounted.current || request !== epoch.current) return;
      setMembers(nextMembers);
      setPage(result);
      setActiveQuery(q);
      activeCursor.current = cursor;
      setLoaded(true);
    },
    [api, team.id],
  );
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      if (mounted.current) {
        ++epoch.current;
        setPage(emptyPage);
        setMembers([]);
        setLoaded(false);
        setInvitation(null);
        setError(message(error));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh().catch((error) => {
      if (mounted.current) setError(message(error));
    });
    return () => {
      mounted.current = false;
      ++epoch.current;
    };
  }, [refresh]);
  const onFocus = useEffectEvent(() => {
    void refresh(activeQuery, activeCursor.current, {
      background: true,
    }).catch((error) => {
      if (!mounted.current) return;
      setInvitation(null);
      setPage(emptyPage);
      setMembers([]);
      setLoaded(false);
      setError(message(error));
    });
  });
  useEffect(() => {
    const listener = () => onFocus();
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  }, []);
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
        onRetry={() => void run(() => refresh(activeQuery))}
        visible={Boolean(error) && !loaded}
      />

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
                      void run(async () => {
                        await api.setTeamMemberRole(team.id, member.id, next);
                        await refresh(activeQuery);
                      });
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
                    onClick={() =>
                      void run(async () => {
                        await api.removeTeamMember(team.id, member.id);
                        await refresh(activeQuery);
                      })
                    }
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

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        {team.role !== "member" ? (
          <form
            className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                setInvitation(null);
                const next = await api.inviteTeamMember(team.id, {
                  email: email.trim(),
                  role,
                });
                if (mounted.current) {
                  setInvitation(next);
                  setEmail("");
                }
                await refresh(activeQuery);
              });
            }}
          >
            <h3 className="text-xs font-semibold text-foreground">
              Invite a teammate
            </h3>
            <div className="grid gap-1.5">
              <Label htmlFor="team-member-email">Member email</Label>
              <Input
                id="team-member-email"
                onChange={(event) => setEmail(event.target.value)}
                required
                type="email"
                value={email}
              />
            </div>
            {team.role === "owner" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="team-member-role">Invitation role</Label>
                <NativeSelect
                  id="team-member-role"
                  onChange={(event) =>
                    setRole(event.target.value === "admin" ? "admin" : "member")
                  }
                  value={role}
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </NativeSelect>
              </div>
            ) : null}
            <Button
              className="w-fit"
              disabled={busy || !email.trim()}
              size="sm"
              type="submit"
            >
              Create invitation
            </Button>
          </form>
        ) : null}

        <form
          className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selectedMemory) return;
            void run(async () => {
              if (!intent.current || intent.current.memoryId !== memoryId)
                intent.current = { memoryId, requestId: crypto.randomUUID() };
              await api.shareMemory(team.id, intent.current);
              intent.current = null;
              setMemoryId("");
              await refresh(activeQuery);
            });
          }}
        >
          <div className="flex items-center gap-1.5">
            <h3 className="text-xs font-semibold text-foreground">
              Share one of your memories
            </h3>
            <InfoTooltip
              content={`Owner: you. Shares only the selected snapshot read-only with ${team.name}. New edits stay private.`}
              label="Memory sharing scope"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="share-memory">Your active memory version</Label>
            <NativeSelect
              disabled={busy}
              id="share-memory"
              onChange={(event) => {
                setMemoryId(event.target.value);
                intent.current = null;
              }}
              value={memoryId}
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
        </form>
      </div>

      {invitation ? (
        <section
          aria-label="New invitation"
          className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/20"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              Copy &amp; deliver privately (shown once)
            </span>
            <span className="text-[11px] text-muted-foreground">
              Expires {new Date(invitation.expiresAt).toLocaleString()}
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
              <Label htmlFor="new-invitation-secret">
                New invitation secret
              </Label>
              <Input
                id="new-invitation-secret"
                readOnly
                value={invitation.token}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => setInvitation(null)}
              size="sm"
              type="button"
              variant="outline"
            >
              Dismiss secret
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.revokeTeamInvitation(
                    team.id,
                    invitation.invitationId,
                  );
                  setInvitation(null);
                  await refresh(activeQuery);
                })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              Revoke invitation
            </Button>
          </div>
        </section>
      ) : null}

      <form
        className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => refresh(query.trim()));
        }}
      >
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="shared-search">Search shared memories</Label>
          <Input
            id="shared-search"
            maxLength={500}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter shared snapshots on this page"
            value={query}
          />
        </div>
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
                  onClick={() =>
                    void run(async () => {
                      setPage(emptyPage);
                      await api.revokeSharedMemory(team.id, memory.shareId);
                      await refresh(activeQuery);
                    })
                  }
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
          onClick={() => void run(() => refresh(activeQuery, page.nextCursor))}
          size="sm"
          type="button"
          variant="outline"
        >
          Next shared page
        </Button>
      ) : null}

      {team.role !== "owner" ? (
        <Button
          className="w-fit"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api.removeTeamMember(team.id, team.memberId);
              await onMembershipChange();
            })
          }
          size="sm"
          type="button"
          variant="outline"
        >
          Leave team
        </Button>
      ) : (
        <form
          className="flex flex-col gap-2.5 rounded-lg border border-red-200 bg-red-50/40 p-3.5 dark:border-red-900/60 dark:bg-red-950/20"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await api.deleteWorkspace(team.id, confirmation);
              await onMembershipChange();
            });
          }}
        >
          <div className="flex items-center gap-1.5">
            <h3 className="text-xs font-semibold text-foreground">
              Delete team
            </h3>
            <InfoTooltip
              content="Removes this team, its memberships, and shares. Personal memories remain intact."
              label="Delete team impact"
            />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="delete-team-name">Confirm team name</Label>
              <Input
                id="delete-team-name"
                onChange={(event) => setConfirmation(event.target.value)}
                placeholder={team.name}
                value={confirmation}
              />
            </div>
            <Button
              disabled={busy || confirmation !== team.name}
              size="sm"
              type="submit"
              variant="destructive"
            >
              Delete team
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
