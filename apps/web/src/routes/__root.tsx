import { TooltipProvider } from "@openmemory/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Toaster } from "sonner";
import { useThemeSync } from "../lib/theme";
import type { RouterContext } from "../router";
import "../styles/app.css";

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    links: [
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/openmemory-logo.jpg" },
    ],
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "OpenMemory" },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  const resolvedTheme = useThemeSync();
  const { queryClient } = Route.useRouteContext();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        {/* Render-blocking so the stored theme applies before first paint. */}
        <script src="/theme-init.js" />
      </head>
      <body>
        <TooltipProvider delayDuration={200}>
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        </TooltipProvider>
        <Toaster
          closeButton
          position="bottom-right"
          richColors
          theme={resolvedTheme}
        />
        <Scripts />
      </body>
    </html>
  );
}
