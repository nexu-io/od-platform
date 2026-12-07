import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { compositionFile } from "../env.ts";
import { composeProducts } from "./compose.ts";

export default defineConfig({
  plugins: [react(), composeProducts(compositionFile, true)],
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "src/ssr/entry.tsx",
    rollupOptions: { output: { entryFileNames: "entry.mjs" } },
  },
});
