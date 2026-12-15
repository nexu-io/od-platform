import type { Rolldown } from "vite";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { assertProductCss } from "./product-css.ts";

export function lazyStyleTags(bundle: Rolldown.OutputBundle, entries: Map<string, string>) {
  const tags = [];
  const roots = new Set(entries.values());
  const initial = new Set<string>();
  const deferred = new Map<string, Set<string>>();
  for (const [name, id] of entries) {
    const entry = Object.values(bundle).find(
      (chunk) => chunk.type === "chunk" && chunk.facadeModuleId === id,
    );
    if (!entry) continue;
    const files = new Set([entry.fileName]);
    const lazy = new Set<string>();
    const styles = new Set<string>();
    deferred.set(name, styles);
    for (const queue of [files, lazy]) {
      for (const file of queue) {
        if (queue === lazy && files.has(file)) continue;
        const chunk = bundle[file];
        if (chunk?.type !== "chunk") continue;
        if (
          chunk !== entry &&
          (chunk.isEntry || (chunk.facadeModuleId && roots.has(chunk.facadeModuleId)))
        )
          continue;
        for (const dep of chunk.imports) queue.add(dep);
        for (const dep of chunk.dynamicImports) lazy.add(dep);
        for (const css of chunk.viteMetadata?.importedCss ?? [])
          (queue === files ? initial : styles).add(css);
      }
    }
  }
  for (const [name, styles] of deferred) {
    for (const file of styles) {
      if (initial.has(file)) continue;
      const asset = bundle[file];
      if (asset?.type !== "asset") throw new Error(`Missing lazy stylesheet: ${file}`);
      if (name !== MOTION_PRODUCT) {
        const bytes = typeof asset.source === "string" ? Buffer.from(asset.source) : asset.source;
        assertProductCss(file, bytes, name);
      }
      tags.push({
        tag: "meta",
        attrs: { name: "od-lazy-style", "data-product": name, content: file },
      });
    }
  }
  return tags;
}
