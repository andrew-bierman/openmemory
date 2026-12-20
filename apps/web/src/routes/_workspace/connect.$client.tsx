import { createFileRoute, notFound } from "@tanstack/react-router";
import { isMcpClientId } from "../../features/connect/mcp-clients";

export const Route = createFileRoute("/_workspace/connect/$client")({
  beforeLoad: ({ params }) => {
    if (!isMcpClientId(params.client)) {
      throw notFound({ routeId: "/_workspace" });
    }
  },
  component: () => null,
});
