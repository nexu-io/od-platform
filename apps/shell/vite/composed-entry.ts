import type { Rolldown } from "vite";

export function composedImplementation(
  bundle: Rolldown.OutputBundle,
  entry: Rolldown.OutputChunk,
  moduleId: string,
) {
  const [importedFile] = entry.imports;
  const implementation =
    importedFile && entry.moduleIds.length === 0 && entry.imports.length === 1
      ? bundle[importedFile]
      : undefined;
  return implementation?.type === "chunk" && implementation.moduleIds.includes(moduleId)
    ? implementation
    : entry;
}
