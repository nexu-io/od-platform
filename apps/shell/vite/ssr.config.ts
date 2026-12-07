import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { compositionFile, compositionSsr } from "../env.ts";
import { composeProducts } from "./compose.ts";

export default defineConfig({
  plugins: [react(), composeProducts(compositionFile, { server: true, stream: compositionSsr })],
  publicDir: false,
  resolve: { dedupe: ["react", "react-dom", "@opendesignai/contracts"] },
  ssr: { noExternal: true },
  build: {
    ssr: "src/ssr/entry.tsx",
    rollupOptions: { output: { entryFileNames: "entry.mjs" } },
  },
});
