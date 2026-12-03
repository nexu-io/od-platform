import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const gateway = process.env.OD_GATEWAY_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  build: { target: "es2024" },
  server: {
    proxy: {
      "/__od": gateway,
      "/api": gateway,
    },
  },
});
