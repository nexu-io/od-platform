import type { Rolldown } from "vite";

export function lazyStyleTags(bundle: Rolldown.OutputBundle, entries: Map<string, string>) {
  const tags = [];
  for (const [name, id] of entries) {
    const entry = Object.values(bundle).find(
      (chunk) => chunk.type === "chunk" && chunk.facadeModuleId === id,
    );
    if (!entry) continue;
    const files = new Set([entry.fileName]);
    const styles = new Set<string>();
    const deferred = new Set<string>();
    for (const file of files) {
      const chunk = bundle[file];
      if (chunk?.type !== "chunk") continue;
      for (const dep of chunk.imports) files.add(dep);
      for (const dep of chunk.dynamicImports) deferred.add(dep);
      for (const css of chunk.viteMetadata?.importedCss ?? []) styles.add(css);
    }
    const lazy = new Set<string>();
    for (const file of deferred) {
      if (files.has(file)) continue;
      const chunk = bundle[file];
      if (chunk?.type !== "chunk") continue;
      for (const dep of [...chunk.imports, ...chunk.dynamicImports]) deferred.add(dep);
      for (const css of chunk.viteMetadata?.importedCss ?? []) if (!styles.has(css)) lazy.add(css);
    }
    for (const file of lazy)
      tags.push({
        tag: "meta",
        attrs: { name: "od-lazy-style", "data-product": name, content: file },
      });
  }
  return tags;
}
