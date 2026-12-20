import { Card } from "@openmemory/ui";
import { createFileRoute, useParams } from "@tanstack/react-router";
import { isMcpClientId } from "../../features/connect/mcp-clients";
import { McpSetup } from "../../features/connect/mcp-setup";
import { useWorkspace } from "../../features/workspace/workspace-context";

// Web route for MCP Setup. `/mcp` itself is the Worker's MCP protocol
// endpoint (wrangler routes `/mcp` and `/mcp/*` to it), so the page lives at
// `/connect`; `/connect/$client` is a child that only adds the path param.
export const Route = createFileRoute("/_workspace/connect")({
  component: ConnectRoute,
  head: () => ({ meta: [{ title: "MCP Setup · OpenMemory" }] }),
  staticData: { title: "MCP Setup" },
});

function ConnectRoute() {
  const { sessionUser } = useWorkspace();
  const client = useParams({
    select: (params) => params.client,
    strict: false,
  });
  return (
    <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
      <McpSetup
        client={client && isMcpClientId(client) ? client : undefined}
        key={sessionUser?.id ?? "signed-out"}
      />
    </Card>
  );
}
