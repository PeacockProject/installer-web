import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { installRelay, mirror } from "./network.js";
export default defineConfig({
  build: { target: "es2022" },
  plugins: [
    react(),
    {
      name: "peacock",
      configureServer(server) {
        server.middlewares.use(mirror);
        installRelay(server.httpServer, true);
      },
    },
  ],
});
