import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";
import { startupLocaleAssets } from "./startup-locale.ts";

export function initialTheme(): Plugin[] {
  return [
    {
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
                entry: fileURLToPath(
                  new URL("../src/styles/theme-before-paint.ts", import.meta.url),
                ),
                name: "odInitialTheme",
                formats: ["iife"],
                fileName: "initial-theme",
              },
            },
          });
          const output = Array.isArray(result) ? result[0] : result;
          const script = output && "output" in output ? output.output[0] : undefined;
          if (script?.type !== "chunk") throw new Error("Could not bundle the initial shell theme");
          return [
            {
              tag: "script",
              attrs: { id: "od-initial-theme" },
              children: script.code,
              injectTo: "head",
            },
          ];
        },
      },
    },
    {
      name: "od:startup-locale",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(html, { bundle }) {
          const assets = JSON.stringify(startupLocaleAssets(bundle)).replaceAll('"', "&quot;");
          return html.replace(
            '<script id="od-initial-theme">',
            `<script id="od-initial-theme" data-od-locales="${assets}">`,
          );
        },
      },
    },
  ];
}
