import { createFileRoute } from "@tanstack/react-router";
import { IngestPage } from "../../features/ingest/ingest-page";

export const Route = createFileRoute("/_workspace/ingest")({
  component: IngestPage,
  head: () => ({ meta: [{ title: "Ingest · OpenMemory" }] }),
  staticData: { title: "Ingest" },
});
