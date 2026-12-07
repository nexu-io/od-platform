import { readShellMeta } from "@opendesignai/dev-runtime";
import { odDevShell } from "@opendesignai/dev-runtime/vite";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

if (!readShellMeta().offer.capabilities.length)
  throw new Error("Expected a shell capability offer");

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    odDevShell({
      entry: "/src/app.tsx",
      home: "/alpha/explore",
      features: { sessionProbe: true },
    }),
  ],
  optimizeDeps: { entries: ["src/app.tsx"] },
});
