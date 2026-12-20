import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const core = `http://127.0.0.1:${process.env.VATAHA_PORT ?? "4747"}`;

export default defineConfig({
  root: fromRoot("src/web"),
  publicDir: fromRoot("assets"),
  plugins: [react(), tailwindcss()],
  // Aliases come from tsconfig.json so the two never drift apart.
  resolve: { tsconfigPaths: true },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": {
        target: core,
        configure(proxy) {
          // The core also checks the browser side of the dev proxy, never a client-supplied port.
          proxy.on("proxyReq", (outgoing, incoming) => {
            outgoing.setHeader("X-Vataha-Dev-Client-Port", String(incoming.socket.remotePort));
          });
        },
      },
      "/ws": { target: core, ws: true },
    },
  },
  build: {
    outDir: fromRoot("dist/web"),
    emptyOutDir: true,
  },
});
