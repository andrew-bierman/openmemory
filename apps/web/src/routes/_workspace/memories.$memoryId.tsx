import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import {
  MemoriesPage,
  type UpdateMemoriesSearch,
} from "../../features/memories/memories-page";
import { validateMemoriesSearch } from "../../features/memories/memories-search";

export const Route = createFileRoute("/_workspace/memories/$memoryId")({
  validateSearch: validateMemoriesSearch,
  component: MemoryDetailRoute,
  head: () => ({ meta: [{ title: "Memory · OpenMemory" }] }),
  staticData: { title: "Memories" },
});

function MemoryDetailRoute() {
  const { memoryId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const updateSearch = useCallback<UpdateMemoriesSearch>(
    (patch, options) => {
      void navigate({
        replace: options?.replace ?? true,
        resetScroll: false,
        search: (previous) => ({ ...previous, ...patch }),
      });
    },
    [navigate],
  );
  return (
    <MemoriesPage
      search={search}
      selectedMemoryId={memoryId}
      updateSearch={updateSearch}
    />
  );
}
