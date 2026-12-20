import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

function extractViewKey(location: {
  pathname: string;
  search?: unknown;
  searchStr?: string;
}): string {
  if (
    typeof location.search === "object" &&
    location.search !== null &&
    "view" in location.search &&
    typeof (location.search as { view?: unknown }).view === "string"
  ) {
    return `${location.pathname}:${(location.search as { view: string }).view}`;
  }
  if (typeof location.searchStr === "string" && location.searchStr) {
    const view = new URLSearchParams(location.searchStr).get("view");
    if (view) {
      return `${location.pathname}:${view}`;
    }
  }
  return `${location.pathname}:recall`;
}

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    getScrollRestorationKey: (location) => extractViewKey(location),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
