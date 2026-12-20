import { createFileRoute } from "@tanstack/react-router";
import { HistoryPage } from "../../features/history/history-page";

export const Route = createFileRoute("/_workspace/history")({
  component: HistoryPage,
  head: () => ({ meta: [{ title: "History · OpenMemory" }] }),
  staticData: { title: "History" },
});
