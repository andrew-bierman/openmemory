import { lazy, Suspense, useCallback } from "react";
import {
  type MemoryPageParams,
  useAccountQuery,
  useMemoryPages,
} from "../workspace/queries";
import { useSessionLoadState } from "../workspace/use-load-state";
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

/** Shareable memories: active ones, newest first, a page at a time. */
const SHAREABLE_MEMORIES_QUERY: MemoryPageParams = {
  limit: 50,
  order: "desc",
  sort: "updated",
  status: "active",
};

function SignedInTeamPanel() {
  const { apiBaseUrl, mainApi, sandboxId, sessionUser } = useWorkspace();
  const { memories, query } = useMemoryPages(SHAREABLE_MEMORIES_QUERY, {
    enabled: !sandboxId,
    ignoreLens: true,
  });
  const { fetchNextPage, hasNextPage } = query;
  const loadMore = useCallback(() => {
    void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage]);
  // Sharing grants come from Main only, so teams stay hidden in a sandbox.
  if (!sessionUser || sandboxId) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <TeamPanel
        api={mainApi}
        key={`${apiBaseUrl}:${sessionUser.id}`}
        memories={memories}
        onLoadMoreMemories={hasNextPage ? loadMore : undefined}
        userId={sessionUser.id}
      />
    </Suspense>
  );
}

export function SettingsPage() {
  const accountQuery = useAccountQuery();
  const account = accountQuery.data ?? null;
  const accountState = useSessionLoadState()(accountQuery);
  return (
    <div className="admin-grid grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <AccountCard account={account} />
      <UsageTierCard account={account} state={accountState} />
      <RuntimeCard />
      {account ? <SignedInTeamPanel /> : null}
      <OAuthGrantsCard />
      <DeleteAccountCard account={account} />
    </div>
  );
}
