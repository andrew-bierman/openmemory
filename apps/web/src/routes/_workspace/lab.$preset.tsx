import { createFileRoute, notFound } from "@tanstack/react-router";
import { isMemoryLabPresetId } from "../../lib/memory-lab-preset";

export const Route = createFileRoute("/_workspace/lab/$preset")({
  beforeLoad: ({ params }) => {
    if (!isMemoryLabPresetId(params.preset)) {
      throw notFound({ routeId: "/_workspace" });
    }
  },
  component: () => null,
});
