import { createFileRoute, useParams } from "@tanstack/react-router";
import { BrainPage } from "../../features/brain/brain-page";
import { validateBrainSearch } from "../../features/brain/brain-search";

// `/brain/$memoryId` is a child of this route, so the knowledge map stays
// mounted while the selected node (path param) changes.
export const Route = createFileRoute("/_workspace/brain")({
  validateSearch: validateBrainSearch,
  component: BrainRoute,
  head: () => ({ meta: [{ title: "Brain · OpenMemory" }] }),
  staticData: { title: "Brain" },
});

function BrainRoute() {
  const search = Route.useSearch();
  const memoryId = useParams({
    select: (params) => params.memoryId,
    strict: false,
  });
  return <BrainPage memoryId={memoryId} search={search} />;
}
