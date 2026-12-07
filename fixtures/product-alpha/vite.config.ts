/**
 * Builds alpha like a product package for build-time composition: an ES module that imports its
 * own CSS, with React, the router and the platform packages left to the shell's build (they
 * are the platform's shared dependencies).
 */
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

export default defineConfig({
  plugins: [react(), tailwind(), stripPropertiesFallback(), importOwnCss()],
  build: {
    target: "es2024",
    lib: {
      entry: { app: "src/app.tsx", Server: "src/stream-server.ts", Hydrate: "src/stream-view.tsx" },
      formats: ["es"],
      cssFileName: "app",
    },
    rolldownOptions: {
      external: [
        /^react(?:\/|$)/,
        /^react-dom(?:\/|$)/,
        /^react-router(?:\/|$)/,
        /^@opendesignai\//,
      ],
    },
  },
});

/** Library builds emit CSS as a file the entry does not import; make the entry import it. */
function importOwnCss(): Plugin {
  return {
    name: "alpha:import-own-css",
    enforce: "post",
    generateBundle(_options, bundle) {
      const css = Object.keys(bundle).filter((file) => file.endsWith(".css"));
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || chunk.name !== "app") continue;
        chunk.code = `${css.map((file) => `import "./${file}";`).join("\n")}\n${chunk.code}`;
      }
    },
  };
}

/**
 * Tailwind 4 adds an `@layer properties { @supports (…) { *, ::before, … { --tw-…: … } } }`
 * fallback for browsers without `@property` (below Tailwind 4's own baseline). Its `*` rule
 * is a global selector, which products may not ship (docs/contract.md §4), and
 * `@tailwindcss/vite` cannot turn it off.
 */
function stripPropertiesFallback(): Plugin {
  return {
    name: "alpha:strip-tailwind-properties-fallback",
    transform(code, id) {
      if (!/\.css(?:$|\?)/.test(id) || !code.includes("@layer properties")) return null;
      let out = code.replace(/@layer\s+properties\s*;/g, "");
      for (
        let start = out.search(/@layer\s+properties\s*\{/);
        start >= 0;
        start = out.search(/@layer\s+properties\s*\{/)
      ) {
        let depth = 0;
        let end = out.indexOf("{", start);
        do {
          if (out[end] === "{") depth += 1;
          else if (out[end] === "}") depth -= 1;
          end += 1;
        } while (depth > 0 && end < out.length);
        out = `${out.slice(0, start)}${out.slice(end)}`;
      }
      return { code: out, map: null };
    },
  };
}
