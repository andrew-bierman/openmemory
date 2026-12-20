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

          // Brain graph stacks: only leaf libraries get their own chunk.
          // three.js core imports nothing back from the graph code, so it can
          // never sit in a chunk cycle. Everything else (d3, kapsule,
          // force-graph, three-forcegraph, addons…) is left to Rollup:
          // hand-splitting them created circular chunk imports that evaluated
          // a module before its dependency and broke both Brain renderers in
          // production only (`TypeError: j is not a function`).
          // `web:chunks:check` loads every built chunk to guard this.
          // three.module re-exports three.core, which imports nothing.
          if (id.includes("/three/build/three.core")) {
            return "three-core";
          }
          if (id.includes("/three/build/")) {
            return "three-vendor";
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
