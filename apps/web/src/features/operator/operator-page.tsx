import { useState } from "react";
import { formatError } from "../../lib/format";
import { ErrorBanner } from "../workspace/error-banner";
import { AuditCard } from "./audit-card";
import { OperatorAuthCard } from "./operator-auth-card";
import { useOperatorClient, useOperatorSessionQuery } from "./operator-queries";
import { TenantsCard } from "./tenants-card";

/**
 * Operator Admin Portal. Auth comes from a Cloudflare Access session or an
 * optional break-glass secret held only in this component's state; the
 * secret is never written to storage, URLs, or query keys.
 */
export function OperatorPage() {
  const [secret, setSecret] = useState("");
  const [revision, setRevision] = useState(0);
  const { client, scope } = useOperatorClient(secret, revision);
  const sessionQuery = useOperatorSessionQuery(client, scope);
  const session = sessionQuery.data;

  function changeSecret(next: string) {
    setSecret(next);
    setRevision((current) => current + 1);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <OperatorAuthCard
        hasSecret={secret !== ""}
        isChecking={sessionQuery.isFetching}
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
