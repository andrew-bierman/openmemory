import type { OperatorSession } from "@openmemory/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatError } from "../../lib/format";
import { ErrorBanner } from "../workspace/error-banner";
import { isUnresolved } from "../workspace/load-state";
import { useWorkspace } from "../workspace/workspace-context";
import { AuditCard } from "./audit-card";
import { OperatorAuthCard } from "./operator-auth-card";
import { operatorKeys } from "./operator-keys";
import { useOperatorClient, useOperatorSessionQuery } from "./operator-queries";
import { TenantsCard } from "./tenants-card";

/**
 * Operator Admin Portal. Auth comes from a Cloudflare Access session or an
 * optional break-glass secret held only in this component's state; the
 * secret is never written to storage, URLs, or query keys.
 */
export function OperatorPage() {
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState("");
  const [revision, setRevision] = useState(0);
  const { client, ready, scope } = useOperatorClient(secret, revision);
  const sessionQuery = useOperatorSessionQuery(client, scope, {
    enabled: ready,
    hasSecret: secret !== "",
  });
  const session = sessionQuery.data;
  const { hasLoadedConnection } = useWorkspace();
  // Until the stored API URL is read the probe is disabled but still coming.
  const isChecking =
    isUnresolved(sessionQuery) && (ready || !hasLoadedConnection);

  // Cancel and purge operator caches when leaving /operator so break-glass
  // tenant PII and session probe state never linger in React Query memory.
  useEffect(() => {
    return () => {
      void queryClient.cancelQueries({ queryKey: operatorKeys.all });
      queryClient.removeQueries({ queryKey: operatorKeys.tenantsPrefix });
      queryClient.removeQueries({ queryKey: operatorKeys.auditPrefix });
      queryClient.removeQueries({
        queryKey: ["openmemory-operator", "session"],
      });
      const probe = queryClient.getQueryData<OperatorSession | null>(
        operatorKeys.sessionProbe,
      );
      if (probe?.authMethod === "operator_secret") {
        queryClient.setQueryData(operatorKeys.sessionProbe, null);
      }
    };
  }, [queryClient]);

  function changeSecret(next: string) {
    void queryClient.cancelQueries({ queryKey: operatorKeys.all });
    queryClient.removeQueries({ queryKey: operatorKeys.tenantsPrefix });
    queryClient.removeQueries({ queryKey: operatorKeys.auditPrefix });
    queryClient.removeQueries({ queryKey: ["openmemory-operator", "session"] });
    if (next === "") {
      queryClient.setQueryData(operatorKeys.sessionProbe, null);
    }
    setSecret(next);
    setRevision((current) => current + 1);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <OperatorAuthCard
        hasSecret={secret !== ""}
        isChecking={isChecking}
        onClearSecret={() => changeSecret("")}
        onSubmitSecret={changeSecret}
        session={session}
      />
      {sessionQuery.error ? (
        <ErrorBanner message={formatError(sessionQuery.error)} />
      ) : null}
      {session ? (
        <>
          <TenantsCard client={client} scope={scope} />
          <AuditCard client={client} scope={scope} />
        </>
      ) : null}
    </div>
  );
}
