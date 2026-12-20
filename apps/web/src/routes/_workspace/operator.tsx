import { createFileRoute } from "@tanstack/react-router";
import { OperatorPage } from "../../features/operator/operator-page";

export const Route = createFileRoute("/_workspace/operator")({
  component: OperatorPage,
  head: () => ({
    meta: [
      { title: "Operator · OpenMemory" },
      { content: "noindex", name: "robots" },
    ],
  }),
  staticData: { title: "Operator" },
});
