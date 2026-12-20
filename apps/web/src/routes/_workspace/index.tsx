import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback } from "react";
import {
  MemoriesPage,
  type UpdateMemoriesSearch,
} from "../../features/memories/memories-page";
import {
  pickMemoriesSearch,
  validateMemoriesSearch,
} from "../../features/memories/memories-search";
import { validateLegacySearch } from "../../features/workspace/legacy-view";

/** The `/_workspace` loader's server hint for signed-out visitors at `/`. */
function isLandingLoaderData(data: unknown) {
  return (
    typeof data === "object" &&
    data !== null &&
    "visitorHint" in data &&
    data.visitorHint === "landing"
  );
}

export const Route = createFileRoute("/_workspace/")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...validateMemoriesSearch(search),
    ...validateLegacySearch(search),
  }),
  // Old `/?view=...` bookmarks and login redirects land on their real path.
  beforeLoad: ({ search }) => {
    const graphSearch = {
      graphRelationship: search.graphRelationship,
      graphSearch: search.graphSearch,
      graphType: search.graphType,
    };
    switch (search.view) {
      case undefined:
        if (search.memoryId) {
          throw redirect({
            params: { memoryId: search.memoryId },
            replace: true,
            search: pickMemoriesSearch(search),
            to: "/memories/$memoryId",
          });
        }
        return;
      case "graph":
        if (search.memoryId) {
          throw redirect({
            params: { memoryId: search.memoryId },
            replace: true,
            search: graphSearch,
            to: "/brain/$memoryId",
          });
        }
        throw redirect({ replace: true, search: graphSearch, to: "/brain" });
      case "ingest":
        throw redirect({ replace: true, to: "/ingest" });
      case "lab":
        throw redirect({ replace: true, to: "/lab" });
      case "mcp":
        throw redirect({ replace: true, to: "/connect" });
      case "operations":
        throw redirect({ replace: true, to: "/operations" });
      case "admin":
        throw redirect({ replace: true, to: "/settings" });
      case "recall":
        if (search.memoryId) {
          throw redirect({
            params: { memoryId: search.memoryId },
            replace: true,
            search: pickMemoriesSearch(search),
            to: "/memories/$memoryId",
          });
        }
        throw redirect({
          replace: true,
          search: pickMemoriesSearch(search),
          to: "/",
        });
    }
  },
  component: MemoriesIndexRoute,
  head: ({ matches }) => {
    const isLanding = matches.some((match) =>
      isLandingLoaderData(match.loaderData),
    );
    return isLanding
      ? {
          meta: [
            { title: "OpenMemory · One memory for every AI agent" },
            {
              content:
                "Open-source, MCP-native memory graph shared by Claude, Cursor, ChatGPT, and your own agents.",
              name: "description",
            },
          ],
        }
      : { meta: [{ title: "Memories · OpenMemory" }] };
  },
  staticData: { title: "Memories" },
});

function MemoriesIndexRoute() {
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
  return <MemoriesPage search={search} updateSearch={updateSearch} />;
}
