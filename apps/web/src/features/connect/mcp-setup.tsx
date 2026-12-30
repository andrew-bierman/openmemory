import type {
  OAuthClientRegistration,
  OAuthConnection,
} from "@openmemory/client";
import {
  Badge,
  Button,
  CodeBlock,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
  InfoTooltip,
  Input,
  Label,
  Switch,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  GitBranch,
  Glasses,
  ShieldCheck,
  Zap,
} from "lucide-react";
import {
  type FormEvent,
  memo,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from "react";
import { parseRedirectUris } from "../../lib/format";
import { cleanBaseUrl } from "../../lib/urls";
import { useIsClient } from "../../lib/use-is-client";
import { MissingLensNotice } from "../lenses/lens-controls";
import { lensLabel } from "../lenses/lens-model";
import { useActiveLens } from "../lenses/lens-queries";
import { CONTEXT_PRE_CLASS } from "../memories/recall-model";
import { CopyTextButton } from "../workspace/copy-text-button";
import type { LoadState } from "../workspace/load-state";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import {
  EMPTY_OAUTH_CLIENTS,
  EMPTY_OAUTH_CONNECTIONS,
} from "../workspace/query-keys";
import {
  useOAuthClientsQuery,
  useOAuthConnectionsQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import {
  useIsSessionResolving,
  useSessionLoadState,
} from "../workspace/use-load-state";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";
import {
  DEFAULT_MCP_CLIENT_ID,
  getMcpEndpoints,
  MCP_CLIENT_IDS,
  MCP_CLIENT_PRESETS,
  type McpClientId,
  type McpEndpoints,
} from "./mcp-clients";
import {
  buildMcpClientConfigJson,
  filterOAuthClients,
  getEndpointFieldEntries,
  getOAuthClientCounts,
  type OAuthClientStatusFilter,
} from "./mcp-setup-model";

const DEFAULT_CLIENT_NAME = "OpenMemory MCP Client";
// Loopback default for native MCP clients; only filled in after hydration so
// server-rendered HTML never embeds a loopback URL.
const DEFAULT_REDIRECT_URI = ["http:", "", "127.0.0.1:39123", "callback"].join(
  "/",
);
const BASE_SCOPES = ["openid", "profile", "memory:read", "memory:write"];
const SHARED_READ_SCOPES = [...BASE_SCOPES, "memory:shared:read"];
const TAB_CLASS =
  "inline-flex h-10 items-center sm:h-8 pointer-coarse:h-10 rounded-md border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const FILTER_PILL_BASE =
  "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const FILTER_PILL_ACTIVE = `${FILTER_PILL_BASE} border-primary bg-muted font-semibold text-foreground`;
const FILTER_PILL_IDLE = `${FILTER_PILL_BASE} border-border bg-card font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground`;

function SectionHeading({
  count,
  state,
  title,
}: Readonly<{ count: number; state: LoadState; title: string }>) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
        {title}
      </h2>
      <Badge variant="secondary">
        <PendingValue className="w-3" state={state}>
          {count}
        </PendingValue>
      </Badge>
    </div>
  );
}

const EndpointFields = memo(function EndpointFields({
  endpoints,
}: Readonly<{ endpoints: McpEndpoints }>) {
  const fields = useMemo(() => getEndpointFieldEntries(endpoints), [endpoints]);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      {fields.map(({ copyLabel, id, label, value }) => (
        <div className="grid min-w-0 gap-1.5" key={id}>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={id}>{label}</Label>
            <CopyTextButton label={copyLabel} text={value} />
          </div>
          <Input id={id} readOnly value={value} />
        </div>
      ))}
    </div>
  );
});

/** What an address with a lens does, and what it does not protect. */
function LensAddressNote({ name }: Readonly<{ name: string }>) {
  return (
    <div
      className="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground"
      data-testid="mcp-lens-note"
      role="note"
    >
      <Glasses aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <p className="m-0 min-w-0 wrap-anywhere">
        An agent added with this address reads through “{name}”, and new
        memories go into it. A lens is not a permission: the same sign-in can
        still read all your memories.
      </p>
    </div>
  );
}

const ClientTabs = memo(function ClientTabs({
  selected,
}: Readonly<{ selected: McpClientId }>) {
  return (
    <nav aria-label="MCP clients" className="flex flex-wrap gap-1.5">
      {MCP_CLIENT_IDS.map((id) => (
        <Link
          className={cn(
            TAB_CLASS,
            id === selected
              ? "border-border bg-background shadow-xs"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
          key={id}
          params={{ client: id }}
          resetScroll={false}
          to="/connect/$client"
        >
          {MCP_CLIENT_PRESETS[id].label}
        </Link>
      ))}
    </nav>
  );
});

const ClientPresetPanel = memo(function ClientPresetPanel({
  client,
  endpoints,
}: Readonly<{ client: McpClientId; endpoints: McpEndpoints }>) {
  const preset = MCP_CLIENT_PRESETS[client];
  const deeplink = preset.deeplink?.(endpoints);
  const snippets = useMemo(
    () => preset.snippets(endpoints),
    [endpoints, preset],
  );
  return (
    <section
      aria-label={`${preset.label} setup`}
      className="flex min-w-0 flex-col gap-2.5"
      data-testid="mcp-client-snippet"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-sm text-foreground">{preset.summary}</p>
        {deeplink ? (
          <Button asChild size="sm">
            <a href={deeplink.href}>
              <Zap aria-hidden="true" className="shrink-0" />
              {deeplink.label}
            </a>
          </Button>
        ) : null}
      </div>
      {preset.steps ? (
        <ol className="m-0 grid list-decimal gap-1 pl-5 text-xs text-muted-foreground">
          {preset.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      {snippets.map((snippet) => (
        <CodeBlock
          code={snippet.code}
          copyLabel={`Copy ${snippet.filename ?? `${preset.label} command`}`}
          filename={snippet.filename}
          key={`${snippet.filename ?? ""}:${snippet.language}`}
          language={snippet.language}
        />
      ))}
      {preset.note ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge
              className="w-fit cursor-help gap-1"
              tabIndex={0}
              variant="outline"
            >
              <ShieldCheck
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
              />
              OAuth 2.1 sign-in
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{preset.note}</TooltipContent>
        </Tooltip>
      ) : null}
    </section>
  );
});

function useOAuthClientMutations() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateOAuth } = useWorkspaceInvalidation();
  const shared = {
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateOAuth,
  };
  return {
    createClient: useMutation({ mutationFn: api.createOAuthClient, ...shared }),
    deleteClient: useMutation({ mutationFn: api.deleteOAuthClient, ...shared }),
    revokeConnection: useMutation({
      mutationFn: api.revokeOAuthConnection,
      ...shared,
    }),
  };
}

function RegistrationForm({
  canManageClients,
  isCreating,
  onCreate,
  onSharedReadAccessChange,
  sharedReadAccess,
}: Readonly<{
  canManageClients: boolean;
  isCreating: boolean;
  onCreate: (input: { name: string; redirectUris: string[] }) => void;
  onSharedReadAccessChange: (value: boolean) => void;
  sharedReadAccess: boolean;
}>) {
  const isClient = useIsClient();
  const [clientName, setClientName] = useState(DEFAULT_CLIENT_NAME);
  const [redirectUris, setRedirectUris] = useState<string | null>(null);
  const redirectValue = redirectUris ?? (isClient ? DEFAULT_REDIRECT_URI : "");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onCreate({
      name: clientName.trim() || DEFAULT_CLIENT_NAME,
      redirectUris: parseRedirectUris(redirectValue),
    });
  }
  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={submit}
    >
      <div className="flex min-w-0 items-center gap-2 sm:col-span-2">
        <Switch
          aria-labelledby="oauthSharedReadLabel"
          checked={sharedReadAccess}
          id="oauthSharedRead"
          onCheckedChange={onSharedReadAccessChange}
        />
        <Label
          className="min-w-0 text-xs"
          htmlFor="oauthSharedRead"
          id="oauthSharedReadLabel"
        >
          Allow reading accepted teams’ shared memories
        </Label>
        <InfoTooltip
          content="Adds optional memory:shared:read scope. Consent and revocation remain enforced."
          label="Shared read scope info"
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="oauthClientName">Client name</Label>
        <Input
          disabled={!canManageClients}
          id="oauthClientName"
          onChange={(event) => setClientName(event.target.value)}
          placeholder="Cursor MCP"
          value={clientName}
        />
      </div>
      <div className="grid min-w-0 gap-1.5 sm:col-span-2">
        <Label htmlFor="oauthRedirectUris">Redirect URIs</Label>
        <Textarea
          disabled={!canManageClients}
          id="oauthRedirectUris"
          onChange={(event) => setRedirectUris(event.target.value)}
          placeholder="One redirect URI per line"
          value={redirectValue}
        />
      </div>
      <div className="sm:col-span-2">
        <Button
          disabled={!canManageClients || isCreating}
          size="sm"
          type="submit"
        >
          {isCreating ? "Creating..." : "Create client"}
        </Button>
      </div>
    </form>
  );
}

const ClientList = memo(function ClientList({
  clients,
  isDeleting,
  onDelete,
}: Readonly<{
  clients: OAuthClientRegistration[];
  isDeleting: boolean;
  onDelete: (clientId: string) => void;
}>) {
  const [statusFilter, setStatusFilter] =
    useState<OAuthClientStatusFilter>("all");
  const counts = useMemo(() => getOAuthClientCounts(clients), [clients]);
  const showStatusFilter = counts.active > 0 && counts.disabled > 0;
  const effectiveFilter = showStatusFilter ? statusFilter : "all";
  const visibleClients = useMemo(
    () => filterOAuthClients(clients, effectiveFilter),
    [clients, effectiveFilter],
  );
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {showStatusFilter ? (
        <div
          aria-label="Filter registered clients by status"
          className="flex flex-wrap items-center gap-1.5"
          role="group"
        >
          {(
            [
              ["all", `All (${counts.total})`],
              ["active", `Active (${counts.active})`],
              ["disabled", `Disabled (${counts.disabled})`],
            ] as const
          ).map(([value, label]) => (
            <button
              aria-pressed={effectiveFilter === value}
              className={
                effectiveFilter === value
                  ? FILTER_PILL_ACTIVE
                  : FILTER_PILL_IDLE
              }
              key={value}
              onClick={() => setStatusFilter(value)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {visibleClients.map((client) => (
        <article
          className="memory flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3.5"
          key={client.clientId}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              aria-hidden="true"
              className={
                client.disabled
                  ? "h-2 w-2 shrink-0 rounded-full bg-zinc-400"
                  : "h-2 w-2 shrink-0 rounded-full bg-emerald-500"
              }
            />
            <Badge>{client.name}</Badge>
            <Badge variant="outline">
              {client.disabled ? "disabled" : "active"}
            </Badge>
            {client.scopes.map((scope) => (
              <Badge key={scope} variant="secondary">
                {scope}
              </Badge>
            ))}
            <span className="ml-auto">
              <CopyTextButton
                label={`Copy client ID for ${client.name}`}
                text={client.clientId}
              />
            </span>
          </div>
          <pre className={CONTEXT_PRE_CLASS}>{client.clientId}</pre>
          <div className="flex flex-wrap gap-1.5">
            {client.redirectUris.map((uri) => (
              <Badge className="break-all" key={uri} variant="outline">
                {uri}
              </Badge>
            ))}
          </div>
          <div>
            <Button
              disabled={client.disabled || isDeleting}
              onClick={() => onDelete(client.clientId)}
              size="sm"
              type="button"
              variant="outline"
            >
              {client.disabled ? "Disabled" : "Disable"}
            </Button>
          </div>
        </article>
      ))}
    </div>
  );
});

const ConnectionList = memo(function ConnectionList({
  connections,
  isRevoking,
  onRevoke,
  state,
}: Readonly<{
  connections: OAuthConnection[];
  isRevoking: boolean;
  onRevoke: (clientId: string) => void;
  state: LoadState;
}>) {
  if (state === "loading") {
    return <PendingBlock className="h-4" label="Loading authorized clients" />;
  }
  if (connections.length === 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        {state === "error"
          ? "Authorized clients are unavailable"
          : "No authorized clients"}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {connections.map((connection) => (
        <article
          className="memory flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3.5"
          key={connection.clientId}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-500"
            />
            <Badge>{connection.name}</Badge>
            {connection.scopes.map((scope) => (
              <Badge key={scope} variant="outline">
                {scope}
              </Badge>
            ))}
            <span className="ml-auto">
              <CopyTextButton
                label={`Copy client ID for ${connection.name}`}
                text={connection.clientId}
              />
            </span>
          </div>
          <pre className={CONTEXT_PRE_CLASS}>{connection.clientId}</pre>
          <div>
            <Button
              disabled={isRevoking}
              onClick={() => onRevoke(connection.clientId)}
              size="sm"
              type="button"
              variant="outline"
            >
              Revoke
            </Button>
          </div>
        </article>
      ))}
    </div>
  );
});

function SignInToRegister() {
  return (
    <div className="rounded-lg border border-border bg-muted/40 p-4 text-center">
      <h3 className="m-0 text-sm font-semibold text-foreground">
        Sign in to register clients
      </h3>
      <p className="mt-1 mb-0 text-xs text-muted-foreground">
        Persistent OAuth clients require a hosted session.
      </p>
    </div>
  );
}

function AdvancedOAuthClients({
  canManageClients,
  children,
  count,
  state,
}: Readonly<{
  canManageClients: boolean;
  children: ReactNode;
  count: number;
  state: LoadState;
}>) {
  return (
    <Collapsible className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <CollapsibleTrigger className="group flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex min-w-0 items-center gap-2">
          <span>Advanced: Manual OAuth client (non-DCR clients only)</span>
          {canManageClients ? (
            <Badge variant="secondary">
              <PendingValue className="w-3" state={state}>
                {count}
              </PendingValue>
            </Badge>
          ) : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex min-w-0 flex-col gap-3.5 border-t border-border p-3.5">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function McpSetupHeader({ sandboxId }: Readonly<{ sandboxId: string | null }>) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
        MCP
      </h2>
      <InfoTooltip
        content="Connect any MCP client in one step. OAuth 2.1 + PKCE with Dynamic Client Registration handles sign-in."
        label="About MCP setup"
      />
      {sandboxId ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge
              className="gap-1"
              data-testid="mcp-sandbox-badge"
              tabIndex={0}
              variant="outline"
            >
              <GitBranch aria-hidden="true" className="size-3 shrink-0" />
              Sandbox URL
            </Badge>
          </TooltipTrigger>
          <TooltipContent>
            Clients added with this URL read and write the active sandbox.
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

const McpEndpointsSection = memo(function McpEndpointsSection({
  endpoints,
  scopes,
}: Readonly<{ endpoints: McpEndpoints; scopes: readonly string[] }>) {
  const clientConfigJson = useMemo(
    () => buildMcpClientConfigJson(endpoints, scopes),
    [endpoints, scopes],
  );
  return (
    <>
      <div className="flex items-center gap-2">
        <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
          Endpoints
        </h2>
        <InfoTooltip
          content="Discovery URLs for clients that ask for them explicitly."
          label="About MCP endpoints"
        />
      </div>
      <EndpointFields endpoints={endpoints} />
      <CodeBlock
        code={clientConfigJson}
        copyLabel="Copy client config"
        data-testid="mcp-client-config"
        filename="client-config.json"
        language="json"
      />
    </>
  );
});

function RegisteredClientsStatus({
  canManageClients,
  clients,
  isDeleting,
  isSessionResolving,
  onDelete,
  state,
}: Readonly<{
  canManageClients: boolean;
  clients: OAuthClientRegistration[];
  isDeleting: boolean;
  isSessionResolving: boolean;
  onDelete: (clientId: string) => void;
  state: LoadState;
}>) {
  return (
    <>
      {canManageClients || isSessionResolving ? null : <SignInToRegister />}
      {state === "loading" ? (
        <PendingBlock className="h-4" label="Loading registered clients" />
      ) : canManageClients && clients.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {state === "error"
            ? "Registered clients are unavailable."
            : "No registered clients yet."}
        </p>
      ) : null}
      {clients.length > 0 ? (
        <ClientList
          clients={clients}
          isDeleting={isDeleting}
          onDelete={onDelete}
        />
      ) : null}
    </>
  );
}

/**
 * MCP Connect Hub: per-client 1-click presets, authorized connections,
 * discovery endpoints, and (tucked away) manual OAuth client registration.
 * The parent keys it by session user, so the shared-read opt-in resets for a
 * different identity.
 */
export function McpSetup({
  client,
}: Readonly<{ client: McpClientId | undefined }>) {
  const { apiUrl, lensId, sandboxId, sessionUser } = useWorkspace();
  const { lens, missing: lensMissing } = useActiveLens();
  const loadState = useSessionLoadState();
  const isSessionResolving = useIsSessionResolving();
  const clientsQuery = useOAuthClientsQuery();
  const clients = clientsQuery.data ?? EMPTY_OAUTH_CLIENTS;
  const clientsState = loadState(clientsQuery);
  const connectionsQuery = useOAuthConnectionsQuery();
  const connections = connectionsQuery.data ?? EMPTY_OAUTH_CONNECTIONS;
  const connectionsState = loadState(connectionsQuery);
  const { createClient, deleteClient, revokeConnection } =
    useOAuthClientMutations();
  const [sharedReadAccess, setSharedReadAccess] = useState(false);
  const canManageClients = Boolean(sessionUser);
  const selected = client ?? DEFAULT_MCP_CLIENT_ID;
  const endpoints = useMemo(
    () => getMcpEndpoints(cleanBaseUrl(apiUrl), sandboxId, lensId),
    [apiUrl, lensId, sandboxId],
  );
  const scopes = sharedReadAccess ? SHARED_READ_SCOPES : BASE_SCOPES;
  const handleRevoke = useCallback(
    (clientId: string) => revokeConnection.mutate(clientId),
    [revokeConnection],
  );
  const handleCreate = useCallback(
    ({ name, redirectUris }: { name: string; redirectUris: string[] }) => {
      if (!createClient.isPending) {
        createClient.mutate({ name, redirectUris, scopes });
      }
    },
    [createClient, scopes],
  );
  const handleDelete = useCallback(
    (clientId: string) => deleteClient.mutate(clientId),
    [deleteClient],
  );

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <McpSetupHeader sandboxId={sandboxId} />
      {lensMissing ? (
        <MissingLensNotice />
      ) : (
        <>
          <ClientTabs selected={selected} />
          <ClientPresetPanel client={selected} endpoints={endpoints} />
          {lensId === null ? null : (
            <LensAddressNote name={lens ? lensLabel(lens) : lensId} />
          )}
        </>
      )}
      <SectionHeading
        count={connections.length}
        state={connectionsState}
        title="Connections"
      />
      <ConnectionList
        connections={connections}
        isRevoking={revokeConnection.isPending}
        onRevoke={handleRevoke}
        state={connectionsState}
      />
      {lensMissing ? null : (
        <McpEndpointsSection endpoints={endpoints} scopes={scopes} />
      )}
      <AdvancedOAuthClients
        canManageClients={canManageClients}
        count={clients.length}
        state={clientsState}
      >
        <RegistrationForm
          canManageClients={canManageClients}
          isCreating={createClient.isPending}
          onCreate={handleCreate}
          onSharedReadAccessChange={setSharedReadAccess}
          sharedReadAccess={sharedReadAccess}
        />
        <RegisteredClientsStatus
          canManageClients={canManageClients}
          clients={clients}
          isDeleting={deleteClient.isPending}
          isSessionResolving={isSessionResolving}
          onDelete={handleDelete}
          state={clientsState}
        />
      </AdvancedOAuthClients>
    </div>
  );
}
