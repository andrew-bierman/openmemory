import { createFileRoute, useParams } from "@tanstack/react-router";
import { LabPage } from "../../features/lab/lab-page";
import { isMemoryLabPresetId } from "../../lib/memory-lab-preset";

export const Route = createFileRoute("/_workspace/lab")({
  component: LabRoute,
  head: () => ({ meta: [{ title: "Memory Lab · OpenMemory" }] }),
  staticData: { title: "Memory Lab" },
});

function LabRoute() {
  const preset = useParams({
    select: (params) => params.preset,
    strict: false,
  });
  return (
    <LabPage
      preset={preset && isMemoryLabPresetId(preset) ? preset : undefined}
    />
  );
}
