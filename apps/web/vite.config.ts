import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const threeWebgpuStub = fileURLToPath(
  new URL("./src/three-webgpu-stub.ts", import.meta.url),
);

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
          if (!id.includes("node_modules")) {
            return undefined;
          }

          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/scheduler/")
          ) {
            return "react-vendor";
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
  plugins: [tsconfigPaths(), tailwindcss(), tanstackStart(), react()],
});
