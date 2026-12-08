import { fileURLToPath } from "node:url";
import { normalizePath, type IndexHtmlTransformContext } from "vite";
import { shellLocales } from "../../../registry/shell-locales.ts";

export function startupLocaleAssets(bundle: IndexHtmlTransformContext["bundle"]) {
  const entries = Object.values(bundle ?? {});
  return Object.fromEntries(
    shellLocales.flatMap(({ code }) => {
      const id = normalizePath(
        fileURLToPath(new URL(`../src/i18n/locales/${code}.json`, import.meta.url)),
      );
      const chunk = entries.find((entry) => entry.type === "chunk" && entry.facadeModuleId === id);
      return chunk?.type === "chunk" ? [[code, `/${chunk.fileName}`]] : [];
    }),
  );
}
