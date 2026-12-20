import { createFileRoute } from "@tanstack/react-router";
import { OperationsPage } from "../../features/operations/operations-page";

export const Route = createFileRoute("/_workspace/operations")({
  component: OperationsPage,
  head: () => ({ meta: [{ title: "Operations · OpenMemory" }] }),
  staticData: { title: "Operations" },
});
