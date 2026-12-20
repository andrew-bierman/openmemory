import { lazy, Suspense } from "react";
import { EMPTY_MEMORIES } from "../workspace/query-keys";
import { useAccountQuery, useMemoriesQuery } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import { AccountCard } from "./account-card";
import { DeleteAccountCard } from "./delete-account-card";
import { OAuthGrantsCard } from "./oauth-grants-card";
import { RuntimeCard } from "./runtime-card";
import { UsageTierCard } from "./usage-tier-card";

const TeamPanel = lazy(() =>
  import("../../team-components").then((module) => ({
    default: module.TeamPanel,
  })),
);

function SignedInTeamPanel() {
  const { api, apiBaseUrl, sessionUser } = useWorkspace();
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  if (!sessionUser) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <TeamPanel
        api={api}
        key={`${apiBaseUrl}:${sessionUser.id}`}
        memories={memories}
        userId={sessionUser.id}
      />
    </Suspense>
  );
}

export function SettingsPage() {
  const account = useAccountQuery().data ?? null;
  return (
    <div className="admin-grid grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <AccountCard account={account} />
      <UsageTierCard account={account} />
      <RuntimeCard />
      {account ? <SignedInTeamPanel /> : null}
      <OAuthGrantsCard />
      <DeleteAccountCard account={account} />
    </div>
  );
}
