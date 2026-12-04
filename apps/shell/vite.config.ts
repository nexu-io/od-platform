import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { gatewayUrl } from "./env.ts";

export default defineConfig({
  plugins: [react()],
  build: { target: "es2024" },
  server: {
    proxy: {
      "/__od": gatewayUrl,
      "/api": gatewayUrl,
    },
  },
});
