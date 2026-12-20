import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { RouteErrorFallback, RouteNotFound } from "./route-boundaries";
import { routeTree } from "./routeTree.gen";

export type RouterContext = {
  queryClient: QueryClient;
};

/**
 * Scroll positions are keyed by top-level section: switching between `/`,
 * `/brain`, `/settings`, ... starts each section at its own position, while
 * path params (`/brain/$memoryId`) and search filters stay on the same key.
 * `/memories/$memoryId` shares the Memories (`/`) key.
 */
export function getScrollRestorationKey(location: { pathname: string }) {
  const section = location.pathname.split("/").slice(0, 2).join("/") || "/";
  return section === "/memories" ? "/" : section;
}

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: 1,
        staleTime: 15_000,
      },
    },
  });
}

export function getRouter() {
  return createRouter({
    context: { queryClient: createAppQueryClient() },
    defaultErrorComponent: RouteErrorFallback,
    defaultNotFoundComponent: RouteNotFound,
    defaultPreload: "intent",
    getScrollRestorationKey,
    routeTree,
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
  interface StaticDataRouteOption {
    /** Heading shown in the workspace header for the matched route. */
    title?: string;
  }
}
