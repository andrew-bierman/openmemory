import { TooltipProvider } from "@openmemory/ui";
import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Toaster } from "sonner";
import { useThemeSync } from "../lib/theme";
import { QueryProvider } from "../query-provider";
import "../styles/app.css";

export const Route = createRootRoute({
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
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        {/* Render-blocking so the stored theme applies before first paint. */}
        <script src="/theme-init.js" />
      </head>
      <body>
        <TooltipProvider delayDuration={200}>
          <QueryProvider>{children}</QueryProvider>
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
