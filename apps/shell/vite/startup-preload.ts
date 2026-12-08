import type { IndexHtmlTransformContext } from "vite";

type Bundle = NonNullable<IndexHtmlTransformContext["bundle"]>;

export function startupImportFiles(bundle: Bundle, moduleId: string) {
  const chunks = Object.values(bundle).filter((output) => output.type === "chunk");
  const imports = new Set(chunks.flatMap((chunk) => chunk.dynamicImports));
  const entry = chunks.find(
    (chunk) => chunk.facadeModuleId === moduleId && imports.has(chunk.fileName),
  );
  if (!entry) return;
  const implementations = entry.imports.filter((file) => {
    const chunk = bundle[file];
    return chunk?.type === "chunk" && chunk.moduleIds.includes(moduleId);
  });
  return [entry.fileName, ...implementations];
}
