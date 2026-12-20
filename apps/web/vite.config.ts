import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const threeWebgpuStub = fileURLToPath(
  new URL("./src/three-webgpu-stub.ts", import.meta.url),
);

// Browser-only rendering libraries never run during SSR: charts and the
// knowledge-map canvases mount behind client-only effects and lazy imports.
// Stubbing them out of the server environment keeps the Worker bundle small.
const CLIENT_ONLY_MODULE =
  /^(?:three(?:\/.*)?|react-force-graph-(?:2d|3d)|recharts|three-spritetext)$/;
const CLIENT_ONLY_STUB_ID = "\0openmemory-client-only-stub";

function clientOnlyModulesInSsr(): Plugin {
  return {
    name: "openmemory:client-only-modules-in-ssr",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name !== "client",
    resolveId(id) {
      return CLIENT_ONLY_MODULE.test(id) ? CLIENT_ONLY_STUB_ID : undefined;
    },
    load(id) {
      if (id !== CLIENT_ONLY_STUB_ID) {
        return undefined;
      }
      return {
        code: "const ClientOnly = () => null;\nexport default new Proxy(ClientOnly, { get: (target, key) => key === '__esModule' ? false : target });\n",
        syntheticNamedExports: true,
      };
    },
  };
}

export default defineConfig({
  resolve: {
    alias: {
      "three/webgpu": threeWebgpuStub,
    },
  },
  server: {
    host: "127.0.0.1",
    port: 54152,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Shell and disclosure primitives only route chunks use. Without
          // this, the eager `@openmemory/ui` barrel pulls them into the entry.
          if (
            /\/packages\/ui\/src\/(?:components\/(?:accordion|avatar|dropdown-menu|hover-card|learn-more|select|sheet|sidebar|skeleton|status-dot)\.tsx|hooks\/)/.test(
              id,
            )
          ) {
            return "ui-shell";
          }

          // Rollup pulls a manual chunk's dependencies into it, so the
          // primitives the entry needs (button, tooltip, cn) get their own.
          if (id.includes("/packages/ui/src/")) {
            return "ui-core";
          }

          if (!id.includes("node_modules")) {
            return undefined;
          }

          // XState (incl. `@xstate/react`, whose path contains "/react/")
          // stays in the lazy Brain route chunk, never the eager vendor.
          if (id.includes("/xstate/") || id.includes("/@xstate/")) {
            return undefined;
          }

          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/scheduler/")
          ) {
            return "react-vendor";
          }

          // Forms and virtual lists load with the routes that use them, not
          // with the router in the entry chunk.
          if (
            /\/@tanstack\/(?:react-form|form-core|react-virtual|virtual-core)\//.test(
              id,
            )
          ) {
            return "tanstack-lazy-vendor";
          }

          if (id.includes("/@tanstack/") || id.includes("@tanstack+")) {
            return "tanstack-vendor";
          }

          if (
            id.includes("/@radix-ui/") ||
            id.includes("@radix-ui+") ||
            id.includes("/sonner/")
          ) {
            return "radix-vendor";
          }

          if (
            id.includes("/@floating-ui/") ||
            id.includes("@floating-ui+") ||
            id.includes("/jotai/")
          ) {
            return "ui-state-vendor";
          }

          if (id.includes("/lucide-react/") || id.includes("lucide-react@")) {
            return "icons-vendor";
          }

          if (id.includes("/zod/")) {
            return "zod-vendor";
          }

          if (id.includes("/recharts/")) {
            return "charts-vendor";
          }

          if (id.includes("/d3-")) {
            return "d3-vendor";
          }

          if (id.includes("/three/build/three.core")) {
            return "three-core";
          }

          if (
            id.includes("/three/examples/") ||
            id.includes("/three/addons/")
          ) {
            return "three-addons";
          }

          if (id.includes("/three/")) {
            return "three-vendor";
          }

          if (
            id.includes("/react-force-graph-3d/") ||
            id.includes("/3d-force-graph/") ||
            id.includes("/three-forcegraph/") ||
            id.includes("/three-render-objects/") ||
            id.includes("/three-spritetext/")
          ) {
            return "graph3d-vendor";
          }

          if (
            id.includes("/react-force-graph-2d/") ||
            id.includes("/force-graph/") ||
            id.includes("/kapsule/") ||
            id.includes("/lodash-es/")
          ) {
            return "graph-vendor";
          }

          return undefined;
        },
      },
    },
  },
  plugins: [
    clientOnlyModulesInSsr(),
    tsconfigPaths(),
    tailwindcss(),
    // TanStack Start always splits route components into lazy chunks, so the
    // router plugin's `autoCodeSplitting` option is not exposed (or needed).
    tanstackStart(),
    react(),
  ],
});
