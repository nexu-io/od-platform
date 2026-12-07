import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";

export function initialTheme(): Plugin {
  return {
    name: "od:initial-theme",
    transformIndexHtml: {
      order: "pre",
      async handler() {
        const result = await build({
          configFile: false,
          logLevel: "silent",
          publicDir: false,
          build: {
            write: false,
            lib: {
              entry: fileURLToPath(new URL("../src/styles/theme-before-paint.ts", import.meta.url)),
              name: "odInitialTheme",
              formats: ["iife"],
              fileName: "initial-theme",
            },
          },
        });
        const output = Array.isArray(result) ? result[0] : result;
        const script = output && "output" in output ? output.output[0] : undefined;
        if (script?.type !== "chunk") throw new Error("Could not bundle the initial shell theme");
        return [{ tag: "script", children: script.code, injectTo: "head" }];
      },
    },
  };
}
