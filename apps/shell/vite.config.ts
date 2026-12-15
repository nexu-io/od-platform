import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { Features } from "lightningcss";
import { defineConfig } from "vite";
import migration from "../../registry/migration.json" with { type: "json" };
import { compositionFile, gatewayUrl } from "./env.ts";
import { composeProducts } from "./vite/compose.ts";
import { finalSymbols } from "./vite/final-symbols.ts";
import { hostStyles } from "./vite/host-styles.ts";
import { initialTheme } from "./vite/initial-theme.ts";
import { tailwindPropertiesFallback } from "./vite/tailwind-polyfill.ts";

const proxy = {
  "^/(?:__od|ofrep|api|auth|mcp|oauth|connect|mcp-ui|\\.well-known)(?:/|\\?|$)": gatewayUrl,
  "^/install\\.md(?:\\?|$)": gatewayUrl,
  ...Object.fromEntries(
    [
      ...migration.prefixes.map((path) => [path, "(?:/|\\?|$)"] as const),
      ...migration.paths.map((path) => [path, "(?:\\?|$)"] as const),
    ].map(([path, suffix]) => [
      `^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${suffix}`,
      gatewayUrl,
    ]),
  ),
};

export default defineConfig({
  experimental: {
    renderBuiltUrl(filename, { hostType, hostId }) {
      if (hostType === "js" && hostId.startsWith("assets/")) {
        const relative = "../".repeat(hostId.split("/").length - 1) + filename;
        return { runtime: `new URL(${JSON.stringify(relative)}, import.meta.url).href` };
      }
      return { relative: hostType !== "html" };
    },
  },
  plugins: [
    ...finalSymbols(),
    react(),
    tailwind(),
    tailwindPropertiesFallback(),
    initialTheme(),
    hostStyles(fileURLToPath(new URL("src", import.meta.url))),
    // Product packages built into the shell (B4); none unless OD_COMPOSE names a file.
    composeProducts(compositionFile),
  ],
  // No build.target: Vite's default, `baseline-widely-available` (Chrome and Edge 111, Firefox
  // 114, Safari and iOS 16.4). The browsers the shell supports are decided in B3-1, not here.
  css: { lightningcss: { exclude: Features.LightDark } },
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "react-router",
      "@opendesignai/contracts",
      "@opendesignai/shell-sdk",
    ],
  },
  server: { proxy },
  preview: { proxy },
});
