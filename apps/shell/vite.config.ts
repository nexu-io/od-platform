import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { compositionFile, gatewayUrl } from "./env.ts";
import { composeProducts } from "./vite/compose.ts";
import { hostStyles } from "./vite/host-styles.ts";
import { tailwindPropertiesFallback } from "./vite/tailwind-polyfill.ts";

const proxy = { "/__od": gatewayUrl, "/api": gatewayUrl };

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    tailwindPropertiesFallback(),
    hostStyles(fileURLToPath(new URL("src", import.meta.url))),
    // Product packages built into the shell (B4); none unless OD_COMPOSE names a file.
    composeProducts(compositionFile),
  ],
  build: { target: "es2024" },
  server: { proxy },
  preview: { proxy },
});
