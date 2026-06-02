import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const clientPort = Number(process.env.PORT ?? 5173);
const apiPort = Number(process.env.API_PORT ?? 3001);

export default defineConfig({
  plugins: [react()],
  // react-draggable (transitively via react-rnd) references
  // `process.env.NODE_ENV` at runtime. The browser has no `process`,
  // so the reference throws "process is not defined" the moment a
  // <Rnd> mounts. Inline the value at build time so the reference is
  // resolved before it ever runs.
  define: {
    "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "development"),
  },
  server: {
    port: clientPort,
    strictPort: true,
    allowedHosts: [".trycloudflare.com"],
    headers: {
      "Cache-Control": "no-store",
    },
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      "/ws": {
        target: `ws://127.0.0.1:${apiPort}`,
        ws: true,
      },
    },
  },
});
